const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const { initDb, persistNow, ProjectsDB, EnvDB, LogsDB } = require('./src/db');
const fileService = require('./src/fileService');
const botManager = require('./src/botManager');

const PORT = process.env.PORT || 3000;

const app = express();

// Allow the frontend to be hosted separately (e.g. Vercel) and call this runner.
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, app: 'botstudio', uptime: process.uptime(), time: Date.now() });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 3000 }
});

function slugify(name) {
  const base = String(name || 'bot')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'bot';
  return base + '-' + crypto.randomBytes(3).toString('hex');
}

function enrich(p) {
  return { ...p, auto_restart: !!p.auto_restart, runtime: botManager.getStatus(p.id) };
}

function findProject(req, res) {
  const project = ProjectsDB.get(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return null;
  }
  return project;
}

app.get('/api/projects', (req, res) => {
  res.json({ projects: ProjectsDB.list().map(enrich) });
});

app.post('/api/projects', (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Project name is required' });
    const id = crypto.randomUUID();
    const folderName = slugify(name);
    fileService.createStarterTemplate(id, name);
    const project = ProjectsDB.create({ id, name, folderName, entryFile: 'index.js' });
    res.status(201).json({ project: enrich(project) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/projects/upload-folder', upload.array('files'), (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'No files uploaded' });

    let relPaths = [];
    try { relPaths = JSON.parse(req.body.relativePaths || '[]'); } catch (_) {}
    if (!Array.isArray(relPaths)) relPaths = [];

    const firstRel = String(relPaths[0] || files[0].originalname || 'Uploaded Bot');
    const defaultName = firstRel.split('/')[0] || 'Uploaded Bot';
    const name = String(req.body.name || defaultName).trim() || 'Uploaded Bot';

    const id = crypto.randomUUID();
    const folderName = slugify(name);
    const savedCount = fileService.saveUploadedFiles(id, files, relPaths);
    const entryFile = fileService.detectEntryFile(id);
    const project = ProjectsDB.create({ id, name, folderName, entryFile });
    res.status(201).json({ project: enrich(project), savedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/projects/upload-zip', upload.single('zip'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No zip file uploaded' });
    const baseName = path.basename(req.file.originalname || 'Uploaded Bot').replace(/\.zip$/i, '') || 'Uploaded Bot';
    const name = String(req.body.name || baseName).trim() || 'Uploaded Bot';
    const id = crypto.randomUUID();
    const folderName = slugify(name);
    const savedCount = fileService.extractZipUpload(id, req.file.buffer);
    const entryFile = fileService.detectEntryFile(id);
    const project = ProjectsDB.create({ id, name, folderName, entryFile });
    res.status(201).json({ project: enrich(project), savedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects/:id', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  res.json({ project: enrich(project) });
});

app.patch('/api/projects/:id', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const updates = {};
    if (typeof req.body.name === 'string' && req.body.name.trim()) {
      updates.name = req.body.name.trim();
    }
    if (typeof req.body.entry_file === 'string' && req.body.entry_file.trim()) {
      updates.entry_file = req.body.entry_file.trim().replace(/\\/g, '/');
    }
    if (typeof req.body.auto_restart === 'boolean') {
      updates.auto_restart = req.body.auto_restart ? 1 : 0;
    }
    const updated = ProjectsDB.update(project.id, updates);
    res.json({ project: enrich(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/projects/:id', async (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    await botManager.stopBot(project.id);
    ProjectsDB.remove(project.id);
    fileService.deleteProjectFolder(project.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects/:id/files', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const dir = fileService.getProjectDir(project.id);
    res.json({
      tree: fileService.buildTree(project.id),
      hasPackageJson: fs.existsSync(path.join(dir, 'package.json')),
      hasNodeModules: fs.existsSync(path.join(dir, 'node_modules'))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/projects/:id/file', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const relPath = String(req.query.path || '');
    if (!relPath) return res.status(400).json({ error: 'path is required' });
    const data = fileService.readFile(project.id, relPath);
    res.json({ path: relPath, binary: data.binary, content: data.content, size: data.size });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/projects/:id/file', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const relPath = String(req.body.path || '');
    if (!relPath) return res.status(400).json({ error: 'path is required' });
    fileService.writeFile(project.id, relPath, String(req.body.content == null ? '' : req.body.content));
    res.json({ ok: true, path: relPath });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/fs/create', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const relPath = String(req.body.path || '').trim();
    if (!relPath) return res.status(400).json({ error: 'path is required' });
    const type = req.body.type === 'folder' ? 'folder' : 'file';
    fileService.createItem(project.id, relPath, type);
    res.status(201).json({ ok: true, path: relPath, type });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/fs/rename', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const oldPath = String(req.body.oldPath || '').trim();
    const newPath = String(req.body.newPath || '').trim();
    if (!oldPath || !newPath) return res.status(400).json({ error: 'oldPath and newPath are required' });
    fileService.renameItem(project.id, oldPath, newPath);
    res.json({ ok: true, oldPath, newPath });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/projects/:id/fs', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const relPath = String(req.query.path || '').trim();
    if (!relPath) return res.status(400).json({ error: 'path is required' });
    fileService.deleteItem(project.id, relPath);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/upload-files', upload.array('files'), (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'No files uploaded' });
    let relPaths = [];
    try { relPaths = JSON.parse(req.body.relativePaths || '[]'); } catch (_) {}
    if (!Array.isArray(relPaths)) relPaths = [];
    const savedCount = fileService.saveUploadedFiles(project.id, files, relPaths);
    res.json({ ok: true, savedCount });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/run', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    res.json({ ok: true, ...botManager.startBot(project.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/stop', async (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    res.json({ ok: true, ...(await botManager.stopBot(project.id)) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/restart', async (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    res.json({ ok: true, ...(await botManager.restartBot(project.id)) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/projects/:id/npm-install', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    res.json({ ok: true, ...botManager.installDependencies(project.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/projects/:id/logs', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  res.json({ logs: LogsDB.list(project.id, 300) });
});

app.delete('/api/projects/:id/logs', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  LogsDB.clear(project.id);
  res.json({ ok: true });
});

app.get('/api/projects/:id/env', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  res.json({ vars: EnvDB.list(project.id) });
});

app.put('/api/projects/:id/env', (req, res) => {
  const project = findProject(req, res);
  if (!project) return;
  try {
    const vars = Array.isArray(req.body.vars) ? req.body.vars : [];
    res.json({ vars: EnvDB.replace(project.id, vars) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

async function main() {
  await initDb();

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server });

  botManager.setBroadcaster((payload) => {
    const msg = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === 1) client.send(msg);
    }
  });

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'connected' }));
  });

  server.listen(PORT, () => {
    console.log('\n  BotStudio running at http://localhost:' + PORT + '\n');
  });

  botManager.restoreRunningBots();

  const shutdown = async () => {
    console.log('\nShutting down BotStudio...');
    try { await botManager.stopAllGracefullyOnExit(); } catch (_) {}
    persistNow();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
