const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const STORAGE_ROOT = process.env.STORAGE_DIR || '';
const WORKSPACES_ROOT = STORAGE_ROOT
  ? path.join(STORAGE_ROOT, 'workspaces')
  : path.resolve(__dirname, '..', 'workspaces');
const IGNORED_DIRS = new Set(['node_modules', '.git']);

function ensureWorkspacesRoot() {
  if (!fs.existsSync(WORKSPACES_ROOT)) {
    fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
  }
}

function getProjectDir(projectId) {
  ensureWorkspacesRoot();
  const safeId = path.basename(String(projectId));
  return path.join(WORKSPACES_ROOT, safeId);
}

function resolveSafePath(projectId, relPath = '') {
  const root = getProjectDir(projectId);
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const target = path.resolve(root, normalized);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('Invalid path: directory traversal is not allowed.');
  }
  return { root, target, relPath: normalized };
}

function createStarterTemplate(projectId, projectName) {
  const root = getProjectDir(projectId);
  fs.mkdirSync(path.join(root, 'commands'), { recursive: true });

  const pkg = {
    name: projectName.toLowerCase().replace(/[^a-z0-9-_]+/g, '-') || 'discord-bot',
    version: '1.0.0',
    main: 'index.js',
    scripts: {
      start: 'node index.js'
    },
    dependencies: {
      'discord.js': '^14.16.3'
    }
  };

  const indexJs = `const { Client, GatewayIntentBits, Events } = require('discord.js');
const pingCommand = require('./commands/ping');

const token = process.env.DISCORD_TOKEN;

if (!token) {
  console.error('❌ Missing DISCORD_TOKEN in Environment Variables!');
  console.log('👉 Open the "Env Vars" tab, add DISCORD_TOKEN, click Save, then press Run.');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(\`✅ Logged in as \${readyClient.user.tag}!\`);
});

client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  if (message.content === '!ping') {
    await pingCommand.execute(message);
  }
});

client.login(token).catch((err) => {
  console.error('Failed to login:', err.message);
  process.exit(1);
});
`;

  const pingJs = `module.exports = {
  name: 'ping',
  async execute(message) {
    const sent = await message.reply('Pinging...');
    const latency = sent.createdTimestamp - message.createdTimestamp;
    await sent.edit(\`🏓 Pong! Latency: \${latency}ms\`);
  }
};
`;

  const envExample = `# Put your secrets in the "Env Vars" tab in Bot Studio
DISCORD_TOKEN=your_bot_token_here
`;

  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
  fs.writeFileSync(path.join(root, 'index.js'), indexJs, 'utf8');
  fs.writeFileSync(path.join(root, 'commands', 'ping.js'), pingJs, 'utf8');
  fs.writeFileSync(path.join(root, '.env.example'), envExample, 'utf8');
}

function buildTree(projectId, relDir = '') {
  const { root, target } = resolveSafePath(projectId, relDir);
  if (!fs.existsSync(target)) return [];

  const entries = fs.readdirSync(target, { withFileTypes: true });
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const result = [];
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(target, entry.name);
    const itemRel = path.relative(root, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      result.push({
        name: entry.name,
        path: itemRel,
        type: 'folder',
        children: buildTree(projectId, itemRel)
      });
    } else {
      const stats = fs.statSync(fullPath);
      result.push({
        name: entry.name,
        path: itemRel,
        type: 'file',
        size: stats.size
      });
    }
  }
  return result;
}

function readFile(projectId, relPath) {
  const { target } = resolveSafePath(projectId, relPath);
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    throw new Error('File not found.');
  }
  const buf = fs.readFileSync(target);
  // Basic binary check
  const isBinary = buf.includes(0);
  if (isBinary) {
    return { binary: true, content: '[Binary file cannot be edited in text editor]', size: buf.length };
  }
  return { binary: false, content: buf.toString('utf8'), size: buf.length };
}

function writeFile(projectId, relPath, content) {
  const { target } = resolveSafePath(projectId, relPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content ?? '', 'utf8');
}

function createItem(projectId, relPath, type) {
  const { target } = resolveSafePath(projectId, relPath);
  if (fs.existsSync(target)) {
    throw new Error('An item with that name already exists.');
  }
  if (type === 'folder') {
    fs.mkdirSync(target, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '', 'utf8');
  }
}

function renameItem(projectId, oldRelPath, newRelPath) {
  const src = resolveSafePath(projectId, oldRelPath);
  const dest = resolveSafePath(projectId, newRelPath);
  if (!fs.existsSync(src.target)) throw new Error('Source item does not exist.');
  if (fs.existsSync(dest.target)) throw new Error('Destination already exists.');
  fs.mkdirSync(path.dirname(dest.target), { recursive: true });
  fs.renameSync(src.target, dest.target);
}

function deleteItem(projectId, relPath) {
  const { root, target } = resolveSafePath(projectId, relPath);
  if (target === root) throw new Error('Cannot delete project root.');
  if (!fs.existsSync(target)) return;
  fs.rmSync(target, { recursive: true, force: true });
}

function deleteProjectFolder(projectId) {
  const root = getProjectDir(projectId);
  if (fs.existsSync(root)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function detectEntryFile(projectId) {
  const root = getProjectDir(projectId);
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.main && fs.existsSync(path.join(root, pkg.main))) {
        return pkg.main;
      }
    } catch {}
  }
  for (const candidate of ['index.js', 'bot.js', 'main.js', 'src/index.js', 'app.js']) {
    if (fs.existsSync(path.join(root, candidate))) return candidate;
  }
  return 'index.js';
}

function saveUploadedFiles(projectId, files, relativePaths = []) {
  const root = getProjectDir(projectId);
  fs.mkdirSync(root, { recursive: true });

  // Determine common top-level folder prefix if user uploaded a single folder via webkitdirectory
  const normalizedPaths = files.map((file, idx) => {
    const raw = relativePaths[idx] || file.originalname;
    return String(raw).replace(/\\/g, '/').replace(/^\/+/, '');
  });

  let stripPrefix = '';
  if (normalizedPaths.length > 0 && normalizedPaths.every(p => p.includes('/'))) {
    const firstSeg = normalizedPaths[0].split('/')[0];
    if (firstSeg && normalizedPaths.every(p => p.startsWith(firstSeg + '/'))) {
      stripPrefix = firstSeg + '/';
    }
  }

  let savedCount = 0;
  for (let i = 0; i < files.length; i++) {
    let rel = normalizedPaths[i];
    if (stripPrefix && rel.startsWith(stripPrefix)) {
      rel = rel.slice(stripPrefix.length);
    }
    if (!rel) continue;
    // Skip node_modules or .git from uploaded desktop folder so upload stays fast & clean
    const parts = rel.split('/');
    if (parts.some(p => p === 'node_modules' || p === '.git')) continue;

    const { target } = resolveSafePath(projectId, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, files[i].buffer);
    savedCount++;
  }
  return savedCount;
}

function extractZipUpload(projectId, zipBuffer) {
  const root = getProjectDir(projectId);
  fs.mkdirSync(root, { recursive: true });
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();

  // Check if all entries share a single root folder
  const fileEntries = entries.filter(e => !e.isDirectory);
  let stripPrefix = '';
  if (fileEntries.length > 0) {
    const paths = fileEntries.map(e => e.entryName.replace(/\\/g, '/'));
    const firstSeg = paths[0].split('/')[0];
    if (firstSeg && paths.every(p => p.startsWith(firstSeg + '/'))) {
      stripPrefix = firstSeg + '/';
    }
  }

  let savedCount = 0;
  for (const entry of fileEntries) {
    let rel = entry.entryName.replace(/\\/g, '/');
    if (stripPrefix && rel.startsWith(stripPrefix)) {
      rel = rel.slice(stripPrefix.length);
    }
    if (!rel) continue;
    const parts = rel.split('/');
    if (parts.some(p => p === 'node_modules' || p === '.git')) continue;

    const { target } = resolveSafePath(projectId, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, entry.getData());
    savedCount++;
  }
  return savedCount;
}

module.exports = {
  getProjectDir,
  createStarterTemplate,
  buildTree,
  readFile,
  writeFile,
  createItem,
  renameItem,
  deleteItem,
  deleteProjectFolder,
  detectEntryFile,
  saveUploadedFiles,
  extractZipUpload
};
