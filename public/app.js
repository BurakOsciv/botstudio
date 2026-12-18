const state = {
  projects: [],
  activeProjectId: localStorage.getItem('botstudio_active_project') || null,
  runnerUrl: localStorage.getItem('botstudio_runner_url') || '',
  sameOriginBackend: false,
  tree: [],
  openTabs: [], // [{ path, content, savedContent, binary }]
  activeFilePath: null,
  expandedFolders: new Set(),
  envVars: [],
  logs: [],
  ws: null
};

const el = (id) => document.getElementById(id);

function toast(message, type = 'info') {
  const div = document.createElement('div');
  div.className = `toast ${type}`;
  div.textContent = message;
  el('toastContainer').appendChild(div);
  setTimeout(() => div.remove(), 3500);
}

function isLocalHost() {
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '';
}

function apiBase() {
  return state.runnerUrl ? state.runnerUrl.replace(/\/+$/, '') : '';
}

// When the UI is hosted statically (e.g. Vercel) there is no backend on this origin.
function missingRunner() {
  return !state.runnerUrl && !state.sameOriginBackend && !isLocalHost();
}

// Ask the current origin whether a BotStudio backend is running here (Railway/Render/VPS).
async function probeBackend() {
  if (state.runnerUrl || isLocalHost()) {
    state.sameOriginBackend = true;
    return;
  }
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    state.sameOriginBackend = res.ok && data && data.app === 'botstudio';
  } catch (_) {
    state.sameOriginBackend = false;
  }
}

async function api(url, options = {}) {
  if (missingRunner()) {
    throw new Error('No backend runner configured. Click the 🌐 button (bottom-left) and paste your runner URL.');
  }
  const fullUrl = /^https?:\/\//i.test(url) ? url : apiBase() + url;
  const res = await fetch(fullUrl, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function openPromptModal({ title, description = '', defaultValue = '', placeholder = '', confirmText = 'Confirm' }) {
  return new Promise((resolve) => {
    const backdrop = el('modalBackdrop');
    el('modalTitle').textContent = title;
    el('modalDesc').textContent = description;
    const input = el('modalInput');
    input.value = defaultValue;
    input.placeholder = placeholder;
    el('modalConfirm').textContent = confirmText;
    backdrop.classList.remove('hidden');
    input.focus();
    input.select();

    const cleanup = (val) => {
      backdrop.classList.add('hidden');
      el('modalConfirm').onclick = null;
      el('modalCancel').onclick = null;
      input.onkeydown = null;
      resolve(val);
    };

    el('modalConfirm').onclick = () => cleanup(input.value.trim());
    el('modalCancel').onclick = () => cleanup(null);
    input.onkeydown = (e) => {
      if (e.key === 'Enter') cleanup(input.value.trim());
      if (e.key === 'Escape') cleanup(null);
    };
  });
}

// WebSocket connection
function connectWS() {
  if (missingRunner()) {
    el('wsIndicator').className = 'ws-dot offline';
    el('wsText').textContent = 'No runner configured';
    return;
  }
  let proto, host;
  if (state.runnerUrl) {
    try {
      const u = new URL(state.runnerUrl);
      proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      host = u.host;
    } catch {
      proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      host = location.host;
    }
  } else {
    proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    host = location.host;
  }
  const ws = new WebSocket(`${proto}//${host}/ws`);
  state.ws = ws;

  ws.onopen = () => {
    el('wsIndicator').className = 'ws-dot online';
    el('wsText').textContent = 'Live Daemon Connected';
  };

  ws.onclose = () => {
    el('wsIndicator').className = 'ws-dot offline';
    el('wsText').textContent = 'Reconnecting...';
    setTimeout(connectWS, 2000);
  };

  ws.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'log' && msg.projectId === state.activeProjectId) {
        appendLogLine(msg.entry);
      } else if (msg.type === 'status') {
        const proj = state.projects.find((p) => p.id === msg.projectId);
        if (proj) {
          proj.runtime = {
            projectId: msg.projectId,
            status: msg.status,
            pid: msg.pid,
            startedAt: msg.startedAt,
            installing: msg.installing
          };
          renderProjectList();
          if (msg.projectId === state.activeProjectId) {
            renderTopBar();
          }
        }
      }
    } catch {}
  };
}

function formatDuration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

setInterval(() => {
  const proj = getActiveProject();
  if (proj && proj.runtime?.status === 'running' && proj.runtime?.startedAt) {
    el('runtimeMeta').textContent = `PID ${proj.runtime.pid} • Uptime ${formatDuration(Date.now() - proj.runtime.startedAt)}`;
  }
}, 1000);

function getActiveProject() {
  return state.projects.find((p) => p.id === state.activeProjectId) || null;
}

async function loadProjects() {
  const data = await api('/api/projects');
  state.projects = data.projects;

  if (state.activeProjectId && !state.projects.some((p) => p.id === state.activeProjectId)) {
    state.activeProjectId = null;
  }
  if (!state.activeProjectId && state.projects.length > 0) {
    state.activeProjectId = state.projects[0].id;
  }

  renderProjectList();
  if (state.activeProjectId) {
    await selectProject(state.activeProjectId);
  } else {
    el('emptyState').classList.remove('hidden');
    el('workspaceView').classList.add('hidden');
  }
}

function renderProjectList() {
  const container = el('projectList');
  container.innerHTML = '';
  for (const p of state.projects) {
    const item = document.createElement('div');
    item.className = `project-item ${p.id === state.activeProjectId ? 'active' : ''}`;
    item.onclick = () => selectProject(p.id);

    const running = p.runtime?.status === 'running';
    item.innerHTML = `
      <div class="project-item-info">
        <div class="project-item-name"></div>
        <div class="project-item-entry"></div>
      </div>
      <span class="dot ${running ? 'running' : 'stopped'}" title="${running ? 'Running' : 'Stopped'}"></span>
    `;
    item.querySelector('.project-item-name').textContent = p.name;
    item.querySelector('.project-item-entry').textContent = p.entry_file || 'index.js';
    container.appendChild(item);
  }
}

async function selectProject(projectId) {
  state.activeProjectId = projectId;
  localStorage.setItem('botstudio_active_project', projectId);
  state.openTabs = [];
  state.activeFilePath = null;
  state.expandedFolders.clear();

  el('emptyState').classList.add('hidden');
  el('workspaceView').classList.remove('hidden');

  renderProjectList();
  renderTopBar();
  renderOpenTabs();
  renderEditor();

  await Promise.all([loadTree(), loadEnvVars(), loadLogs(), loadSettingsForm()]);
}

function renderTopBar() {
  const proj = getActiveProject();
  if (!proj) return;
  el('activeProjectName').textContent = proj.name;
  const running = proj.runtime?.status === 'running';
  const isInstalling = !!proj.runtime?.installing;

  const badge = el('statusBadge');
  badge.className = `status-badge ${running ? 'running' : 'stopped'}`;
  badge.textContent = running ? '● Active' : '● Stopped';

  if (running && proj.runtime?.startedAt) {
    el('runtimeMeta').textContent = `PID ${proj.runtime.pid} • Uptime ${formatDuration(Date.now() - proj.runtime.startedAt)}`;
  } else {
    el('runtimeMeta').textContent = isInstalling ? 'Installing packages...' : '';
  }

  el('btnRun').classList.toggle('hidden', running);
  el('btnStop').classList.toggle('hidden', !running);
  el('btnRestart').classList.toggle('hidden', !running);
  el('btnInstall').disabled = isInstalling;
  el('btnInstall').textContent = isInstalling ? '⏳ Installing...' : '📦 npm install';
}

// File Explorer
async function loadTree() {
  if (!state.activeProjectId) return;
  const data = await api(`/api/projects/${state.activeProjectId}/files`);
  state.tree = data.tree;
  renderTree();
}

function renderTree() {
  const container = el('fileTree');
  container.innerHTML = '';
  renderNodes(state.tree, container, 0);
}

function renderNodes(nodes, container, depth) {
  for (const node of nodes) {
    const row = document.createElement('div');
    row.className = `tree-row ${node.path === state.activeFilePath ? 'selected' : ''}`;
    row.style.paddingLeft = `${10 + depth * 14}px`;

    const isFolder = node.type === 'folder';
    const isExpanded = state.expandedFolders.has(node.path);

    const label = document.createElement('div');
    label.className = 'tree-label';
    label.textContent = isFolder ? `${isExpanded ? '📂' : '📁'} ${node.name}` : `📄 ${node.name}`;

    const actions = document.createElement('div');
    actions.className = 'tree-row-actions';

    const btnRename = document.createElement('button');
    btnRename.textContent = '✎';
    btnRename.title = 'Rename';
    btnRename.onclick = async (e) => {
      e.stopPropagation();
      const newPath = await openPromptModal({
        title: 'Rename / Move',
        description: `Enter new path for "${node.path}"`,
        defaultValue: node.path,
        confirmText: 'Rename'
      });
      if (!newPath || newPath === node.path) return;
      try {
        await api(`/api/projects/${state.activeProjectId}/fs/rename`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ oldPath: node.path, newPath })
        });
        // Update open tabs if file was renamed
        const tab = state.openTabs.find((t) => t.path === node.path);
        if (tab) tab.path = newPath;
        if (state.activeFilePath === node.path) state.activeFilePath = newPath;
        await loadTree();
        renderOpenTabs();
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    const btnDel = document.createElement('button');
    btnDel.textContent = '✕';
    btnDel.title = 'Delete';
    btnDel.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(`Delete "${node.path}"?`)) return;
      try {
        await api(`/api/projects/${state.activeProjectId}/fs?path=${encodeURIComponent(node.path)}`, {
          method: 'DELETE'
        });
        closeTab(node.path, true);
        await loadTree();
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    actions.appendChild(btnRename);
    actions.appendChild(btnDel);
    row.appendChild(label);
    row.appendChild(actions);

    row.onclick = () => {
      if (isFolder) {
        if (state.expandedFolders.has(node.path)) state.expandedFolders.delete(node.path);
        else state.expandedFolders.add(node.path);
        renderTree();
      } else {
        openFile(node.path);
      }
    };

    container.appendChild(row);
    if (isFolder && isExpanded && node.children?.length) {
      renderNodes(node.children, container, depth + 1);
    }
  }
}

async function openFile(filePath) {
  const existing = state.openTabs.find((t) => t.path === filePath);
  if (existing) {
    state.activeFilePath = filePath;
    renderTree();
    renderOpenTabs();
    renderEditor();
    return;
  }
  try {
    const data = await api(`/api/projects/${state.activeProjectId}/file?path=${encodeURIComponent(filePath)}`);
    state.openTabs.push({
      path: filePath,
      content: data.content,
      savedContent: data.content,
      binary: data.binary
    });
    state.activeFilePath = filePath;
    renderTree();
    renderOpenTabs();
    renderEditor();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function closeTab(filePath, force = false) {
  const idx = state.openTabs.findIndex((t) => t.path === filePath);
  if (idx === -1) return;
  const tab = state.openTabs[idx];
  if (!force && tab.content !== tab.savedContent) {
    if (!confirm(`Discard unsaved changes in ${tab.path}?`)) return;
  }
  state.openTabs.splice(idx, 1);
  if (state.activeFilePath === filePath) {
    state.activeFilePath = state.openTabs.length ? state.openTabs[Math.max(0, idx - 1)].path : null;
  }
  renderTree();
  renderOpenTabs();
  renderEditor();
}

function renderOpenTabs() {
  const container = el('openTabs');
  container.innerHTML = '';
  for (const tab of state.openTabs) {
    const dirty = tab.content !== tab.savedContent;
    const div = document.createElement('div');
    div.className = `file-tab ${tab.path === state.activeFilePath ? 'active' : ''}`;
    div.onclick = () => {
      state.activeFilePath = tab.path;
      renderTree();
      renderOpenTabs();
      renderEditor();
    };

    const nameSpan = document.createElement('span');
    nameSpan.textContent = `${tab.path}${dirty ? ' •' : ''}`;

    const closeBtn = document.createElement('span');
    closeBtn.className = 'file-tab-close';
    closeBtn.textContent = '×';
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      closeTab(tab.path);
    };

    div.appendChild(nameSpan);
    div.appendChild(closeBtn);
    container.appendChild(div);
  }
}

function renderEditor() {
  const tab = state.openTabs.find((t) => t.path === state.activeFilePath);
  const editor = el('codeEditor');
  const noFile = el('noFileOpen');

  if (!tab) {
    editor.classList.add('hidden');
    noFile.classList.remove('hidden');
    el('btnSaveFile').disabled = true;
    el('saveHint').textContent = '';
    return;
  }

  noFile.classList.add('hidden');
  editor.classList.remove('hidden');
  editor.value = tab.content;
  editor.readOnly = !!tab.binary;
  const dirty = tab.content !== tab.savedContent;
  el('btnSaveFile').disabled = !dirty || tab.binary;
  el('saveHint').textContent = dirty ? 'Unsaved changes' : '';
}

async function saveActiveFile() {
  const tab = state.openTabs.find((t) => t.path === state.activeFilePath);
  if (!tab || tab.binary) return;
  try {
    await api(`/api/projects/${state.activeProjectId}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: tab.path, content: tab.content })
    });
    tab.savedContent = tab.content;
    renderOpenTabs();
    renderEditor();
    toast(`Saved ${tab.path}`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

// Console Logs
async function loadLogs() {
  if (!state.activeProjectId) return;
  const data = await api(`/api/projects/${state.activeProjectId}/logs`);
  el('consoleOutput').innerHTML = '';
  for (const entry of data.logs) {
    appendLogLine(entry);
  }
}

function appendLogLine(entry) {
  const out = el('consoleOutput');
  const line = document.createElement('div');
  line.className = `log-line log-${entry.level || 'stdout'}`;
  const time = new Date(entry.created_at || Date.now()).toLocaleTimeString();
  const tSpan = document.createElement('span');
  tSpan.className = 'log-time';
  tSpan.textContent = `[${time}]`;
  const msgSpan = document.createElement('span');
  msgSpan.textContent = entry.message;
  line.appendChild(tSpan);
  line.appendChild(msgSpan);
  out.appendChild(line);

  if (out.children.length > 500) {
    out.removeChild(out.firstChild);
  }
  if (el('chkAutoScroll').checked) {
    out.scrollTop = out.scrollHeight;
  }
}

// Env Vars
async function loadEnvVars() {
  if (!state.activeProjectId) return;
  const data = await api(`/api/projects/${state.activeProjectId}/env`);
  state.envVars = data.vars.length ? data.vars : [{ key: 'DISCORD_TOKEN', value: '' }];
  renderEnvRows();
}

function renderEnvRows() {
  const container = el('envRows');
  container.innerHTML = '';
  state.envVars.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'env-row';

    const keyInput = document.createElement('input');
    keyInput.className = 'input';
    keyInput.placeholder = 'KEY (e.g. DISCORD_TOKEN)';
    keyInput.value = item.key;
    keyInput.oninput = (e) => (item.key = e.target.value);

    const valInput = document.createElement('input');
    valInput.className = 'input';
    valInput.type = 'password';
    valInput.placeholder = 'Value';
    valInput.value = item.value;
    valInput.oninput = (e) => (item.value = e.target.value);

    const btnPeek = document.createElement('button');
    btnPeek.className = 'btn btn-secondary btn-sm';
    btnPeek.textContent = '👁';
    btnPeek.onclick = () => {
      valInput.type = valInput.type === 'password' ? 'text' : 'password';
    };

    const btnRemove = document.createElement('button');
    btnRemove.className = 'btn btn-danger btn-sm';
    btnRemove.textContent = '✕';
    btnRemove.onclick = () => {
      state.envVars.splice(idx, 1);
      renderEnvRows();
    };

    row.appendChild(keyInput);
    row.appendChild(valInput);
    row.appendChild(btnPeek);
    row.appendChild(btnRemove);
    container.appendChild(row);
  });
}

// Settings
function loadSettingsForm() {
  const proj = getActiveProject();
  if (!proj) return;
  el('setProjectName').value = proj.name;
  el('setEntryFile').value = proj.entry_file || 'index.js';
  el('setAutoRestart').checked = !!proj.auto_restart;
}

// Create & Upload handlers
async function createNewBotFlow() {
  const name = await openPromptModal({
    title: 'Create New Discord Bot',
    description: 'Creates a ready-to-run Discord.js v14 starter project.',
    placeholder: 'My Awesome Bot',
    confirmText: 'Create Bot'
  });
  if (!name) return;
  try {
    const data = await api('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    });
    await loadProjects();
    await selectProject(data.project.id);
    toast('Starter bot created! Remember to click npm install.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleNewFolderUpload(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  const defaultName = (files[0].webkitRelativePath || files[0].name).split('/')[0] || 'My Bot';
  const name = await openPromptModal({
    title: 'Upload Project Folder',
    description: `Uploading ${files.length} files (node_modules & .git are skipped automatically).`,
    defaultValue: defaultName,
    confirmText: 'Upload & Import'
  });
  if (!name) return;

  const form = new FormData();
  form.append('name', name);
  const relPaths = files.map((f) => f.webkitRelativePath || f.name);
  form.append('relativePaths', JSON.stringify(relPaths));
  for (const f of files) {
    form.append('files', f);
  }

  try {
    toast('Uploading folder...', 'info');
    const data = await api('/api/projects/upload-folder', { method: 'POST', body: form });
    await loadProjects();
    await selectProject(data.project.id);
    toast(`Imported ${data.savedCount} files! Run npm install if needed.`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function handleZipUpload(file) {
  if (!file) return;
  const form = new FormData();
  form.append('zip', file);
  try {
    toast('Extracting ZIP...', 'info');
    const data = await api('/api/projects/upload-zip', { method: 'POST', body: form });
    await loadProjects();
    await selectProject(data.project.id);
    toast(`Imported ${data.savedCount} files from ZIP!`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function configureRunner() {
  const hosted = !isLocalHost();
  const url = await openPromptModal({
    title: hosted ? 'Connect Backend Runner' : 'Runner URL',
    description: hosted
      ? 'This page is hosted statically (Vercel) and cannot run bots itself. Paste the URL of your Node.js runner (run npm start on your PC and expose it with ngrok, or deploy to Railway/Render).'
      : 'Leave empty to use this same server. Set a remote Node.js runner URL if the frontend is hosted separately.',
    defaultValue: state.runnerUrl,
    placeholder: 'https://your-runner.example.com',
    confirmText: 'Save & Reload'
  });
  if (url === null) return;
  const trimmed = url.trim().replace(/\/+$/, '');
  if (trimmed) localStorage.setItem('botstudio_runner_url', trimmed);
  else localStorage.removeItem('botstudio_runner_url');
  toast('Runner URL saved. Reloading...', 'success');
  setTimeout(() => location.reload(), 400);
}

// Bind Events
function bindEvents() {
  el('btnNewProject').onclick = createNewBotFlow;
  el('emptyNewBtn').onclick = createNewBotFlow;

  if (el('btnRunnerConfig')) el('btnRunnerConfig').onclick = configureRunner;

  el('btnUploadFolder').onclick = () => {
    el('inputFolderUpload').value = '';
    el('inputFolderUpload').click();
  };
  el('emptyUploadBtn').onclick = () => {
    el('inputFolderUpload').value = '';
    el('inputFolderUpload').click();
  };
  el('inputFolderUpload').onchange = (e) => handleNewFolderUpload(e.target.files);

  el('btnUploadZip').onclick = () => {
    el('inputZipUpload').value = '';
    el('inputZipUpload').click();
  };
  el('inputZipUpload').onchange = (e) => handleZipUpload(e.target.files[0]);

  el('btnUploadIntoProject').onclick = () => {
    el('inputProjectFolderUpload').value = '';
    el('inputProjectFolderUpload').click();
  };
  el('inputProjectFolderUpload').onchange = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length || !state.activeProjectId) return;
    const form = new FormData();
    form.append('relativePaths', JSON.stringify(files.map((f) => f.webkitRelativePath || f.name)));
    for (const f of files) form.append('files', f);
    try {
      const data = await api(`/api/projects/${state.activeProjectId}/upload-files`, { method: 'POST', body: form });
      await loadTree();
      toast(`Uploaded ${data.savedCount} files into project.`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Navigation tabs
  document.querySelectorAll('.main-tab').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.main-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const view = btn.dataset.view;
      el('viewFiles').classList.toggle('active', view === 'files');
      el('viewEnv').classList.toggle('active', view === 'env');
      el('viewSettings').classList.toggle('active', view === 'settings');
    };
  });

  // Explorer actions
  el('btnNewFile').onclick = async () => {
    const p = await openPromptModal({ title: 'New File', placeholder: 'commands/help.js', confirmText: 'Create' });
    if (!p) return;
    try {
      await api(`/api/projects/${state.activeProjectId}/fs/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: p, type: 'file' })
      });
      await loadTree();
      await openFile(p);
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  el('btnNewFolder').onclick = async () => {
    const p = await openPromptModal({ title: 'New Folder', placeholder: 'events', confirmText: 'Create' });
    if (!p) return;
    try {
      await api(`/api/projects/${state.activeProjectId}/fs/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: p, type: 'folder' })
      });
      state.expandedFolders.add(p);
      await loadTree();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  el('btnRefreshTree').onclick = loadTree;

  // Editor
  el('codeEditor').oninput = (e) => {
    const tab = state.openTabs.find((t) => t.path === state.activeFilePath);
    if (!tab) return;
    tab.content = e.target.value;
    renderOpenTabs();
    const dirty = tab.content !== tab.savedContent;
    el('btnSaveFile').disabled = !dirty || tab.binary;
    el('saveHint').textContent = dirty ? 'Unsaved changes' : '';
  };

  el('codeEditor').onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveActiveFile();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.target;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      ta.value = ta.value.substring(0, start) + '  ' + ta.value.substring(end);
      ta.selectionStart = ta.selectionEnd = start + 2;
      ta.dispatchEvent(new Event('input'));
    }
  };

  el('btnSaveFile').onclick = saveActiveFile;

  // Console
  el('btnClearLogs').onclick = async () => {
    if (!state.activeProjectId) return;
    await api(`/api/projects/${state.activeProjectId}/logs`, { method: 'DELETE' });
    el('consoleOutput').innerHTML = '';
  };

  // Bot controls
  el('btnRun').onclick = async () => {
    try {
      await api(`/api/projects/${state.activeProjectId}/run`, { method: 'POST' });
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  el('btnStop').onclick = async () => {
    try {
      await api(`/api/projects/${state.activeProjectId}/stop`, { method: 'POST' });
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  el('btnRestart').onclick = async () => {
    try {
      await api(`/api/projects/${state.activeProjectId}/restart`, { method: 'POST' });
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  el('btnInstall').onclick = async () => {
    try {
      await api(`/api/projects/${state.activeProjectId}/npm-install`, { method: 'POST' });
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Env Vars
  el('btnAddEnvRow').onclick = () => {
    state.envVars.push({ key: '', value: '' });
    renderEnvRows();
  };

  el('btnSaveEnv').onclick = async () => {
    try {
      const data = await api(`/api/projects/${state.activeProjectId}/env`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vars: state.envVars })
      });
      state.envVars = data.vars;
      renderEnvRows();
      toast('Environment variables saved! Restart bot if currently running.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  // Settings
  el('btnSaveSettings').onclick = async () => {
    try {
      const data = await api(`/api/projects/${state.activeProjectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: el('setProjectName').value.trim(),
          entry_file: el('setEntryFile').value.trim() || 'index.js',
          auto_restart: el('setAutoRestart').checked
        })
      });
      const idx = state.projects.findIndex((p) => p.id === data.project.id);
      if (idx !== -1) state.projects[idx] = data.project;
      renderProjectList();
      renderTopBar();
      toast('Settings saved.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  el('btnDeleteProject').onclick = async () => {
    const proj = getActiveProject();
    if (!proj) return;
    if (!confirm(`Delete project "${proj.name}" and all its files? This cannot be undone.`)) return;
    try {
      await api(`/api/projects/${proj.id}`, { method: 'DELETE' });
      toast('Project deleted.', 'success');
      await loadProjects();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

(async () => {
  bindEvents();
  await probeBackend();
  connectWS();
  if (missingRunner()) {
    setTimeout(configureRunner, 500);
  }
  loadProjects().catch((err) => toast(err.message, 'error'));
})();
