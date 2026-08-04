let stateData = null;
let countdownTimer = null;
let autoRefreshTimer = null;
let currentConfig = null;
let currentChatIds = [];

const CIRCUMFERENCE = 138.2;

const SVGS = {
  gemini: `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" class="gemini-color"><path d="M12 0C12 6.627 6.627 12 0 12C6.627 12 12 17.373 12 24C12 17.373 17.373 12 24 12C17.373 12 12 6.627 12 0Z"/></svg>`,
  anthropic: `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" class="claude-color"><path d="M17.415 3.322c-.378-.204-.845-.06-1.05.318l-3.32 6.04-6.04-3.32c-.378-.204-.846-.06-1.05.318-.204.378-.06.845.318 1.05l6.04 3.32-3.32 6.04c-.204.378-.06.846.318 1.05.378.204.845.06 1.05-.318l3.32-6.04 6.04 3.32c.378.204.846.06 1.05-.318.204-.378.06-.845-.318-1.05l-6.04-3.32 3.32-6.04c.204-.378.06-.845-.318-1.05z"/></svg>`,
  openai: `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" style="color: #10a37f"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.259 23.89a6.0462 6.0462 0 0 0 5.7721-4.2058 5.9847 5.9847 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7469-6.9629z"/></svg>`
};

document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  loadQuota();
  loadSettingsUI();
  startAutoRefresh(60);
});

function setupEventListeners() {
  document.getElementById('refreshBtn').addEventListener('click', () => loadQuota());
  document.getElementById('settingsBtn').addEventListener('click', () => toggleSettingsView());
  document.getElementById('backBtn').addEventListener('click', () => toggleSettingsView(false));
  document.getElementById('quitBtn').addEventListener('click', () => {
    if (window.electronAPI) window.electronAPI.quitApp();
  });

  document.getElementById('toggleModelsBtn').addEventListener('click', () => {
    const list = document.getElementById('modelsList');
    const toggleBtn = document.getElementById('toggleModelsBtn');
    list.classList.toggle('hidden');
    toggleBtn.classList.toggle('active');
  });

  document.getElementById('intervalSelect').addEventListener('change', (e) => {
    startAutoRefresh(parseInt(e.target.value, 10));
  });

  document.getElementById('cfgAlertThreshold').addEventListener('input', (e) => {
    document.getElementById('thresholdVal').textContent = `${e.target.value}%`;
  });

  document.getElementById('addChatIdBtn').addEventListener('click', () => {
    const input = document.getElementById('newChatIdInput');
    const val = input.value.trim();
    if (val && !currentChatIds.includes(val)) {
      currentChatIds.push(val);
      renderChatIdChips();
      input.value = '';
    }
  });

  document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
    await saveSettingsUI();
  });

  document.getElementById('testTelegramBtn').addEventListener('click', async () => {
    const feedback = document.getElementById('testFeedback');
    feedback.textContent = '⏳ Đang gửi thử tin nhắn Telegram...';
    try {
      if (window.electronAPI) {
        const res = await window.electronAPI.testTelegram();
        if (res.success) {
          feedback.textContent = '✅ Đã gửi thành công!';
        } else {
          feedback.textContent = `❌ Lỗi: ${res.error || 'Thất bại'}`;
        }
      }
    } catch (err) {
      feedback.textContent = `❌ Lỗi kết nối: ${err.message}`;
    }
  });
}

function renderChatIdChips() {
  const container = document.getElementById('chatIdChipsList');
  container.innerHTML = '';
  if (currentChatIds.length === 0) {
    container.innerHTML = `<span style="font-size: 10px; color: var(--text-muted);">Chưa có Chat ID (Gõ /start trên Telegram để tự ghép nối)</span>`;
    return;
  }

  currentChatIds.forEach(id => {
    const chip = document.createElement('div');
    chip.className = 'chat-id-chip';
    chip.innerHTML = `
      <span>${id}</span>
      <span class="remove-chip-btn" data-id="${id}">✕</span>
    `;
    chip.querySelector('.remove-chip-btn').addEventListener('click', (e) => {
      const removeId = e.target.getAttribute('data-id');
      currentChatIds = currentChatIds.filter(i => String(i) !== String(removeId));
      renderChatIdChips();
    });
    container.appendChild(chip);
  });
}

function toggleSettingsView(showSettings = null) {
  const dash = document.getElementById('dashboardView');
  const setts = document.getElementById('settingsView');
  const headerTitle = document.getElementById('headerTitle');

  const isShowingSettings = showSettings !== null ? showSettings : setts.classList.contains('hidden');

  if (isShowingSettings) {
    dash.classList.add('hidden');
    setts.classList.remove('hidden');
    headerTitle.textContent = 'Cấu hình Hệ thống';
    loadSettingsUI();
  } else {
    setts.classList.add('hidden');
    dash.classList.remove('hidden');
    headerTitle.textContent = 'Agent Quota Monitor';
  }
}

async function loadSettingsUI() {
  if (!window.electronAPI) return;
  try {
    currentConfig = await window.electronAPI.loadSettings();
    if (currentConfig) {
      document.getElementById('cfgEnableTelegram').checked = !!currentConfig.enableTelegram;
      document.getElementById('cfgBotToken').value = currentConfig.botToken || '';
      document.getElementById('cfgAlertThreshold').value = currentConfig.alertThreshold || 20;
      document.getElementById('thresholdVal').textContent = `${currentConfig.alertThreshold || 20}%`;
      document.getElementById('cfgEnableMacNav').checked = currentConfig.enableMacNotifications !== false;
      document.getElementById('cfgEnableTgAlerts').checked = currentConfig.enableTelegramAlerts !== false;

      // Command permissions
      const cmds = currentConfig.commandSettings || {};
      document.getElementById('cfgEnableQuotaCmd').checked = cmds.enableQuotaCmd !== false;
      document.getElementById('cfgEnableExecCmd').checked = cmds.enableExecCmd !== false;
      document.getElementById('cfgEnableSessionCmd').checked = cmds.enableSessionCmd !== false;
      document.getElementById('cfgEnableApproveCmd').checked = cmds.enableApproveCmd !== false;

      // Chat IDs
      currentChatIds = Array.isArray(currentConfig.allowedChatIds) ? [...currentConfig.allowedChatIds] : [];
      renderChatIdChips();
    }
  } catch (err) {
    console.error('Error loading settings UI:', err);
  }
}

async function saveSettingsUI() {
  if (!window.electronAPI) return;
  const newConfig = {
    enableTelegram: document.getElementById('cfgEnableTelegram').checked,
    botToken: document.getElementById('cfgBotToken').value.trim(),
    alertThreshold: parseInt(document.getElementById('cfgAlertThreshold').value, 10),
    enableMacNotifications: document.getElementById('cfgEnableMacNav').checked,
    enableTelegramAlerts: document.getElementById('cfgEnableTgAlerts').checked,
    allowedChatIds: currentChatIds,
    commandSettings: {
      enableQuotaCmd: document.getElementById('cfgEnableQuotaCmd').checked,
      enableExecCmd: document.getElementById('cfgEnableExecCmd').checked,
      enableSessionCmd: document.getElementById('cfgEnableSessionCmd').checked,
      enableApproveCmd: document.getElementById('cfgEnableApproveCmd').checked
    }
  };

  try {
    await window.electronAPI.saveSettings(newConfig);
    const feedback = document.getElementById('testFeedback');
    feedback.textContent = '✅ Đã lưu cấu hình thành công!';
    setTimeout(() => {
      toggleSettingsView(false);
      feedback.textContent = '';
    }, 800);
  } catch (err) {
    alert(`Lỗi khi lưu cấu hình: ${err.message}`);
  }
}

function startAutoRefresh(seconds) {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  autoRefreshTimer = setInterval(() => {
    loadQuota();
  }, seconds * 1000);
}

async function loadQuota() {
  const refreshBtn = document.getElementById('refreshBtn');
  refreshBtn.classList.add('spinning');

  try {
    if (window.electronAPI) {
      stateData = await window.electronAPI.fetchQuota();
      renderUI(stateData);
    }
  } catch (err) {
    console.error('Error fetching quota:', err);
  } finally {
    refreshBtn.classList.remove('spinning');
  }
}

function renderUI(data) {
  const now = new Date();
  document.getElementById('lastUpdated').textContent = `Cập nhật: ${now.toLocaleTimeString()}`;

  // Codex
  if (data.codex) {
    const c = data.codex;
    document.getElementById('codexPlan').textContent = c.planType || 'PLUS';
    
    if (c.error) {
      document.getElementById('codexStatusBadge').textContent = 'Lỗi kết nối';
      document.getElementById('codexStatusBadge').style.color = 'var(--status-exceeded)';
      updateRing('codexRing', 0);
      document.getElementById('codexPercent').textContent = 'ERR';
    } else {
      updateRing('codexRing', c.remainingPercent);
      document.getElementById('codexPercent').textContent = `${c.remainingPercent}%`;
      document.getElementById('codexUsed').textContent = `${c.usedPercent}%`;
      document.getElementById('codexCredits').textContent = `${c.creditsAvailable} lượt`;

      const statusBadge = document.getElementById('codexStatusBadge');
      if (c.status === 'healthy') {
        statusBadge.textContent = 'Đang hoạt động';
        statusBadge.style.color = 'var(--status-healthy)';
      } else if (c.status === 'warning') {
        statusBadge.textContent = 'Gần hết Quota';
        statusBadge.style.color = 'var(--status-warning)';
      } else {
        statusBadge.textContent = 'Đã Hết Quota';
        statusBadge.style.color = 'var(--status-exceeded)';
      }
    }
  }

  // Antigravity
  if (data.antigravity) {
    const ag = data.antigravity;
    document.getElementById('antigravityPlan').textContent = ag.planType || 'PRO';

    if (ag.error) {
      document.getElementById('antigravityStatusBadge').textContent = 'Chưa đăng nhập';
      document.getElementById('antigravityStatusBadge').style.color = 'var(--status-exceeded)';
      updateRing('antigravityRing', 0);
      document.getElementById('antigravityPercent').textContent = 'ERR';
    } else {
      updateRing('antigravityRing', ag.remainingPercent);
      document.getElementById('antigravityPercent').textContent = `${ag.remainingPercent}%`;

      const statusBadge = document.getElementById('antigravityStatusBadge');
      if (ag.status === 'healthy') {
        statusBadge.textContent = 'Đang hoạt động';
        statusBadge.style.color = 'var(--status-healthy)';
      } else if (ag.status === 'warning') {
        statusBadge.textContent = 'Gần hết Quota';
        statusBadge.style.color = 'var(--status-warning)';
      } else {
        statusBadge.textContent = 'Đã Hết Quota';
        statusBadge.style.color = 'var(--status-exceeded)';
      }

      const q5 = ag.quota5h || {};
      if (q5.gemini) {
        document.getElementById('gemini5hPercent').textContent = `${q5.gemini.remainingPercent}%`;
      }
      if (q5.other) {
        document.getElementById('other5hPercent').textContent = `${q5.other.remainingPercent}%`;
      }

      const q7 = ag.quota7d || {};
      document.getElementById('antigravity7dPercent').textContent = `${q7.remainingPercent || ag.remainingPercent}%`;

      renderModelsList(ag.geminiModels || [], ag.otherModels || []);
    }
  }

  startCountdowns();
}

function updateRing(ringId, percent) {
  const ring = document.getElementById(ringId);
  if (!ring) return;
  const p = Math.max(0, Math.min(100, percent || 0));
  const offset = CIRCUMFERENCE - (p / 100) * CIRCUMFERENCE;
  ring.style.strokeDashoffset = offset;
}

function renderModelsList(geminiModels, otherModels) {
  const container = document.getElementById('modelsList');
  const totalCount = geminiModels.length + otherModels.length;
  document.getElementById('modelCount').textContent = totalCount;
  container.innerHTML = '';

  if (geminiModels.length > 0) {
    const title = document.createElement('div');
    title.className = 'model-group-title';
    title.innerHTML = `${SVGS.gemini} Google Gemini Models (${geminiModels.length})`;
    container.appendChild(title);

    geminiModels.forEach(m => container.appendChild(createModelElement(m)));
  }

  if (otherModels.length > 0) {
    const title = document.createElement('div');
    title.className = 'model-group-title';
    title.style.marginTop = '8px';
    title.innerHTML = `${SVGS.anthropic} Claude & Model khác (${otherModels.length})`;
    container.appendChild(title);

    otherModels.forEach(m => container.appendChild(createModelElement(m)));
  }
}

function createModelElement(m) {
  const div = document.createElement('div');
  div.className = 'model-item';
  const svgIcon = SVGS[m.provider] || SVGS.gemini;

  div.innerHTML = `
    <div class="model-header">
      <div class="model-title-box">
        ${svgIcon}
        <span class="model-name">${m.name}</span>
      </div>
      <span class="model-percent">${m.remainingPercent}%</span>
    </div>
    <div class="bar-bg">
      <div class="bar-fill" style="width: ${m.remainingPercent}%"></div>
    </div>
  `;
  return div;
}

function startCountdowns() {
  if (countdownTimer) clearInterval(countdownTimer);

  const updateClocks = () => {
    const nowSec = Math.floor(Date.now() / 1000);

    if (stateData && stateData.codex && stateData.codex.resetsAt) {
      const diff = stateData.codex.resetsAt - nowSec;
      document.getElementById('codexResetCountdown').textContent = formatCountdown(diff);
    } else {
      document.getElementById('codexResetCountdown').textContent = '--:--:--';
    }

    if (stateData && stateData.antigravity && stateData.antigravity.quota5h && stateData.antigravity.quota5h.gemini && stateData.antigravity.quota5h.gemini.resetsAt) {
      const diff = stateData.antigravity.quota5h.gemini.resetsAt - nowSec;
      document.getElementById('gemini5hReset').textContent = formatCountdown(diff);
    } else {
      document.getElementById('gemini5hReset').textContent = 'Chưa dùng';
    }

    if (stateData && stateData.antigravity && stateData.antigravity.quota5h && stateData.antigravity.quota5h.other && stateData.antigravity.quota5h.other.resetsAt) {
      const diff = stateData.antigravity.quota5h.other.resetsAt - nowSec;
      document.getElementById('other5hReset').textContent = formatCountdown(diff);
    } else {
      document.getElementById('other5hReset').textContent = 'Chưa dùng';
    }

    if (stateData && stateData.antigravity && stateData.antigravity.quota7d && stateData.antigravity.quota7d.resetsAt) {
      const diff = stateData.antigravity.quota7d.resetsAt - nowSec;
      document.getElementById('antigravity7dReset').textContent = formatCountdown(diff);
    } else {
      document.getElementById('antigravity7dReset').textContent = '--:--:--';
    }
  };

  updateClocks();
  countdownTimer = setInterval(updateClocks, 1000);
}

function formatCountdown(seconds) {
  if (seconds <= 0) return 'Đã Reset';
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (days > 0) {
    return `${days}d ${hrs}h ${mins}m`;
  }
  const hh = String(hrs).padStart(2, '0');
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}
