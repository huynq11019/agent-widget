const { app, BrowserWindow, Tray, ipcMain, nativeImage, Notification, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { fetchCodexQuota } = require('./src/fetchers/codexFetcher');
const { fetchAntigravityQuota } = require('./src/fetchers/antigravityFetcher');
const { startTelegramBot, pushAlertToAll, pushCompletionNotice } = require('./src/services/telegramBot');
const { startTaskWatcher } = require('./src/helpers/taskWatcher');

let tray = null;
let window = null;

const SETTINGS_FILE = path.join(os.homedir(), '.agent-quota-widget-config.json');

// Default Settings
let currentSettings = {
  botToken: '5305263765:AAFlK0AgUX7SP81mgIZQXbLnKX2e4B6xPrY',
  enableTelegram: true,
  alertThreshold: 20,
  enableMacNotifications: true,
  enableTelegramAlerts: true,
  allowedChatIds: []
};

function readSettingsFromFile() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      currentSettings = { ...currentSettings, ...data };
    }
  } catch (e) {
    console.error('Error reading settings file:', e);
  }
}

function writeSettingsToFile(newSettings) {
  try {
    currentSettings = { ...currentSettings, ...newSettings };
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(currentSettings, null, 2), 'utf8');
  } catch (e) {
    console.error('Error saving settings file:', e);
  }
}

// Track notification states
const alertState = {
  codex: { warnedLow: false, warnedExceeded: false },
  antigravity: { warnedLow: false, warnedExceeded: false }
};

function createWindow() {
  window = new BrowserWindow({
    width: 360,
    height: 560,
    show: false,
    frame: false,
    fullscreenable: false,
    resizable: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  window.loadFile(path.join(__dirname, 'src/renderer/index.html'));

  window.on('blur', () => {
    if (window && !window.webContents.isDevToolsOpened()) {
      window.hide();
    }
  });
}

function toggleWindow() {
  if (!window) return;
  if (window.isVisible()) {
    window.hide();
  } else {
    showWindow();
  }
}

function showWindow() {
  const trayBounds = tray ? tray.getBounds() : { x: 0, y: 0, width: 0, height: 0 };
  const windowBounds = window.getBounds();
  const primaryDisplay = screen.getPrimaryDisplay();
  const workArea = primaryDisplay.workArea;

  let x, y;
  if (trayBounds.x > 0 || trayBounds.y > 0) {
    x = Math.round(trayBounds.x + trayBounds.width / 2 - windowBounds.width / 2);
    y = process.platform === 'darwin' 
      ? Math.round(trayBounds.y + trayBounds.height + 4)
      : Math.round(trayBounds.y + 4);
  } else {
    x = Math.round(workArea.x + workArea.width - windowBounds.width - 20);
    y = Math.round(workArea.y + 20);
  }

  if (x < workArea.x) x = workArea.x + 10;
  if (x + windowBounds.width > workArea.x + workArea.width) {
    x = workArea.x + workArea.width - windowBounds.width - 10;
  }

  window.setPosition(x, y, false);
  window.show();
  window.focus();
}

function checkAndNotify(agentKey, agentName, percent) {
  if (percent === null || percent === undefined) return;

  const threshold = currentSettings.alertThreshold || 20;
  const state = alertState[agentKey];
  if (!state) return;

  if (percent <= 0) {
    if (!state.warnedExceeded) {
      state.warnedExceeded = true;
      state.warnedLow = true;

      if (currentSettings.enableMacNotifications && Notification.isSupported()) {
        new Notification({
          title: `🔴 Quota ${agentName} đã hết!`,
          body: `Dung lượng Quota của ${agentName} đã chạm 0%. Vui lòng chờ đến mốc Reset.`,
          silent: false
        }).show();
      }

      if (currentSettings.enableTelegramAlerts && currentSettings.enableTelegram) {
        pushAlertToAll(`🔴 <b>CẢNH BÁO QUOTA HẾT!</b>\nDung lượng <b>${agentName}</b> đã chạm 0%.`);
      }
    }
  } else if (percent <= threshold) {
    if (!state.warnedLow) {
      state.warnedLow = true;

      if (currentSettings.enableMacNotifications && Notification.isSupported()) {
        new Notification({
          title: `⚠️ Cảnh báo Quota Thấp (${agentName})`,
          body: `Quota của ${agentName} chỉ còn ${percent}%. Hãy tiết kiệm request!`,
          silent: false
        }).show();
      }

      if (currentSettings.enableTelegramAlerts && currentSettings.enableTelegram) {
        pushAlertToAll(`⚠️ <b>CẢNH BÁO QUOTA THẤP!</b>\nQuota của <b>${agentName}</b> hiện chỉ còn <b>${percent}%</b>.`);
      }
    }
  } else {
    if (state.warnedExceeded || state.warnedLow) {
      if (percent >= 90) {
        if (currentSettings.enableMacNotifications && Notification.isSupported()) {
          new Notification({
            title: `🎉 Quota ${agentName} đã Reset!`,
            body: `Dung lượng Quota của ${agentName} đã được hồi phục lại (${percent}%).`,
            silent: false
          }).show();
        }
        if (currentSettings.enableTelegramAlerts && currentSettings.enableTelegram) {
          pushAlertToAll(`🎉 <b>QUOTA ĐÃ RESET!</b>\nDung lượng <b>${agentName}</b> đã phục hồi lại <b>${percent}%</b>.`);
        }
      }
    }
    state.warnedLow = false;
    state.warnedExceeded = false;
  }
}

async function getQuotaData() {
  const [codex, antigravity] = await Promise.all([
    fetchCodexQuota(),
    fetchAntigravityQuota()
  ]);

  if (codex.remainingPercent !== null) {
    checkAndNotify('codex', 'Codex', codex.remainingPercent);
  }
  if (antigravity.remainingPercent !== null) {
    checkAndNotify('antigravity', 'Antigravity', antigravity.remainingPercent);
  }

  const threshold = currentSettings.alertThreshold || 20;
  let hasExceeded = (codex.remainingPercent !== null && codex.remainingPercent <= 0) ||
                    (antigravity.remainingPercent !== null && antigravity.remainingPercent <= 0);
  let hasWarning = (codex.remainingPercent !== null && codex.remainingPercent <= threshold) ||
                   (antigravity.remainingPercent !== null && antigravity.remainingPercent <= threshold);

  let prefix = '';
  if (hasExceeded) prefix = '🔴 ';
  else if (hasWarning) prefix = '⚠️ ';

  let titleParts = [];
  if (codex.remainingPercent !== null) {
    titleParts.push(`⚡ Codex: ${codex.remainingPercent}%`);
  }
  if (antigravity.remainingPercent !== null) {
    titleParts.push(`🌌 AG: ${antigravity.remainingPercent}%`);
  }

  const fullText = prefix + titleParts.join('  |  ');

  if (tray && titleParts.length > 0) {
    if (tray.setTitle) {
      tray.setTitle(fullText);
    }
    tray.setToolTip(`Agent Quota Monitor: ${fullText}`);
  }

  return {
    timestamp: new Date().toISOString(),
    codex,
    antigravity
  };
}

app.whenReady().then(() => {
  readSettingsFromFile();

  if (app.dock && app.dock.hide) {
    app.dock.hide();
  }

  let trayImage;
  if (process.platform === 'darwin') {
    trayImage = nativeImage.createEmpty();
  } else {
    const iconPath = path.join(__dirname, 'src/icons/trayTemplate.png');
    trayImage = nativeImage.createFromPath(iconPath);
  }

  tray = new Tray(trayImage);
  tray.setToolTip('Agent Quota Monitor (Codex & Antigravity)');
  tray.on('click', () => toggleWindow());

  createWindow();

  if (currentSettings.enableTelegram) {
    startTelegramBot();

    // Start Task Completion Watcher
    startTaskWatcher((completionData) => {
      if (currentSettings.enableTelegramAlerts) {
        pushCompletionNotice(completionData);
      }
    });
  }

  // IPC handlers
  ipcMain.handle('fetch-quota', async () => {
    return await getQuotaData();
  });

  ipcMain.handle('load-settings', () => {
    readSettingsFromFile();
    return currentSettings;
  });

  ipcMain.handle('save-settings', (event, newSettings) => {
    writeSettingsToFile(newSettings);
    if (currentSettings.enableTelegram) {
      startTelegramBot();
    }
    return { success: true };
  });

  ipcMain.handle('test-telegram', async () => {
    try {
      await pushAlertToAll('🔔 <b>TEST KẾT NỐI TELEGRAM BOT</b>\nNếu bạn thấy tin nhắn này, cấu hình Telegram Bot đã hoạt động hoàn hảo!');
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.on('quit-app', () => {
    app.quit();
  });

  getQuotaData();
});

app.on('window-all-closed', (e) => {
  e.preventDefault();
});
