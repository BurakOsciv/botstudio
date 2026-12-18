const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ProjectsDB, EnvDB, LogsDB } = require('./db');
const { getProjectDir } = require('./fileService');

// In-memory runtime registry for active bots & installers
const runtimes = new Map();
const installing = new Set();
let wsBroadcaster = () => {};

function setBroadcaster(fn) {
  wsBroadcaster = fn;
}

function broadcast(payload) {
  try {
    wsBroadcaster(payload);
  } catch {}
}

function emitLog(projectId, level, text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    if (line === '') continue;
    const entry = { level, message: line, created_at: Date.now() };
    LogsDB.add(projectId, level, line);
    broadcast({ type: 'log', projectId, entry });
  }
}

function getStatus(projectId) {
  const rt = runtimes.get(projectId);
  return {
    projectId,
    status: rt ? 'running' : 'stopped',
    pid: rt ? rt.pid : null,
    startedAt: rt ? rt.startedAt : null,
    installing: installing.has(projectId)
  };
}

function broadcastStatus(projectId) {
  broadcast({ type: 'status', ...getStatus(projectId) });
}

function killProcessTree(child) {
  return new Promise((resolve) => {
    if (!child || !child.pid) return resolve();
    if (process.platform === 'win32') {
      exec(`taskkill /PID ${child.pid} /T /F`, () => resolve());
    } else {
      try {
        child.kill('SIGTERM');
      } catch {}
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
        resolve();
      }, 1500);
    }
  });
}

function startBot(projectId) {
  const project = ProjectsDB.get(projectId);
  if (!project) throw new Error('Project not found.');

  if (runtimes.has(projectId)) {
    return getStatus(projectId);
  }

  const cwd = getProjectDir(projectId);
  const entryFile = project.entry_file || 'index.js';
  const entryAbs = path.resolve(cwd, entryFile);

  if (!fs.existsSync(entryAbs)) {
    const msg = `Entry file "${entryFile}" not found. Update Entry File in Settings or create it first.`;
    emitLog(projectId, 'error', msg);
    throw new Error(msg);
  }

  // Build environment variables: base process.env -> project .env file -> SQLite DB (DB wins)
  const env = { ...process.env };
  const envFilePath = path.join(cwd, '.env');
  if (fs.existsSync(envFilePath)) {
    try {
      const envContent = fs.readFileSync(envFilePath, 'utf8');
      for (const line of envContent.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if ((val.startsWith('\"') && val.endsWith('\"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (key) env[key] = val;
      }
      emitLog(projectId, 'system', '📄 Loaded .env file from project folder');
    } catch (e) {
      emitLog(projectId, 'error', `Failed to read .env file: ${e.message}`);
    }
  }
  const envVars = EnvDB.list(projectId);
  for (const item of envVars) {
    if (item.key && item.value !== '' && item.value != null) {
      env[item.key] = item.value;
    }
  }

  ProjectsDB.update(projectId, { desired_state: 'running' });
  emitLog(projectId, 'system', `🚀 Starting bot: node ${entryFile}`);

  const child = spawn(process.execPath, [entryFile], {
    cwd,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const rt = {
    child,
    pid: child.pid,
    startedAt: Date.now(),
    manualStop: false
  };
  runtimes.set(projectId, rt);
  broadcastStatus(projectId);

  child.stdout.on('data', (chunk) => {
    emitLog(projectId, 'stdout', chunk.toString('utf8'));
  });

  child.stderr.on('data', (chunk) => {
    emitLog(projectId, 'stderr', chunk.toString('utf8'));
  });

  child.on('error', (err) => {
    emitLog(projectId, 'error', `Process error: ${err.message}`);
  });

  child.on('exit', (code, signal) => {
    const current = runtimes.get(projectId);
    if (current && current.child === child) {
      runtimes.delete(projectId);
    }
    const wasManual = rt.manualStop;
    emitLog(
      projectId,
      wasManual ? 'system' : code === 0 ? 'system' : 'error',
      `⏹ Process exited (code: ${code ?? 'null'}, signal: ${signal ?? 'none'})`
    );

    const latestProject = ProjectsDB.get(projectId);
    if (!wasManual && latestProject && latestProject.desired_state === 'running' && latestProject.auto_restart) {
      emitLog(projectId, 'system', '🔄 Auto-restart enabled. Restarting in 3 seconds...');
      broadcastStatus(projectId);
      setTimeout(() => {
        const p = ProjectsDB.get(projectId);
        if (p && p.desired_state === 'running' && !runtimes.has(projectId)) {
          try {
            startBot(projectId);
          } catch (e) {
            emitLog(projectId, 'error', `Auto-restart failed: ${e.message}`);
          }
        }
      }, 3000);
      return;
    }

    if (!wasManual) {
      ProjectsDB.update(projectId, { desired_state: 'stopped' });
    }
    broadcastStatus(projectId);
  });

  return getStatus(projectId);
}

async function stopBot(projectId) {
  ProjectsDB.update(projectId, { desired_state: 'stopped' });
  const rt = runtimes.get(projectId);
  if (!rt) {
    broadcastStatus(projectId);
    return getStatus(projectId);
  }
  rt.manualStop = true;
  emitLog(projectId, 'system', '🛑 Stopping bot...');
  await killProcessTree(rt.child);
  runtimes.delete(projectId);
  broadcastStatus(projectId);
  return getStatus(projectId);
}

async function restartBot(projectId) {
  await stopBot(projectId);
  return startBot(projectId);
}

function installDependencies(projectId) {
  const project = ProjectsDB.get(projectId);
  if (!project) throw new Error('Project not found.');
  if (installing.has(projectId)) throw new Error('npm install is already running for this project.');
  if (runtimes.has(projectId)) throw new Error('Stop the bot before running npm install.');

  const cwd = getProjectDir(projectId);
  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error('No package.json found in this project.');
  }

  installing.add(projectId);
  broadcastStatus(projectId);
  emitLog(projectId, 'system', '📦 Running npm install...');

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const child = spawn(npmCmd, ['install', '--no-audit', '--no-fund'], {
    cwd,
    windowsHide: true,
    shell: process.platform === 'win32'
  });

  child.stdout.on('data', (d) => emitLog(projectId, 'stdout', d.toString('utf8')));
  child.stderr.on('data', (d) => emitLog(projectId, 'stderr', d.toString('utf8')));

  child.on('exit', (code) => {
    installing.delete(projectId);
    if (code === 0) {
      emitLog(projectId, 'system', '✅ npm install finished successfully!');
    } else {
      emitLog(projectId, 'error', `❌ npm install exited with code ${code}`);
    }
    broadcastStatus(projectId);
  });

  child.on('error', (err) => {
    installing.delete(projectId);
    emitLog(projectId, 'error', `npm install failed: ${err.message}`);
    broadcastStatus(projectId);
  });

  return { started: true };
}

function restoreRunningBots() {
  const projects = ProjectsDB.list();
  for (const p of projects) {
    if (p.desired_state === 'running') {
      try {
        emitLog(p.id, 'system', '🔁 Server restarted — restoring active bot...');
        startBot(p.id);
      } catch (err) {
        emitLog(p.id, 'error', `Failed to restore bot: ${err.message}`);
      }
    }
  }
}

async function stopAllGracefullyOnExit() {
  for (const [projectId, rt] of runtimes.entries()) {
    rt.manualStop = true;
    // Keep desired_state as 'running' in DB so next server start restores them!
    await killProcessTree(rt.child);
    runtimes.delete(projectId);
  }
}

module.exports = {
  setBroadcaster,
  getStatus,
  startBot,
  stopBot,
  restartBot,
  installDependencies,
  restoreRunningBots,
  stopAllGracefullyOnExit
};
