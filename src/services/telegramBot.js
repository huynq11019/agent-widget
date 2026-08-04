const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { fetchCodexQuota } = require('../fetchers/codexFetcher');
const { fetchAntigravityQuota } = require('../fetchers/antigravityFetcher');
const { getCodexSessions, getAntigravitySessions, getSessionHistory } = require('../helpers/sessionManager');

const BOT_TOKEN = '5305263765:AAFlK0AgUX7SP81mgIZQXbLnKX2e4B6xPrY';
const CONFIG_PATH = path.join(os.homedir(), '.agent-quota-widget-config.json');

let allowedChatIds = new Set();
let commandSettings = {
  enableQuotaCmd: true,
  enableExecCmd: true,
  enableSessionCmd: true,
  enableApproveCmd: true
};

let lastUpdateId = 0;
let isPolling = false;
let pollTimer = null;

const processedUpdateIds = new Set();
const pendingApprovals = new Map();

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (Array.isArray(data.allowedChatIds)) {
        allowedChatIds = new Set(data.allowedChatIds);
      }
      if (data.commandSettings) {
        commandSettings = { ...commandSettings, ...data.commandSettings };
      }
    }
  } catch (e) {
    console.error('Error loading config:', e);
  }
}

function saveConfig() {
  try {
    const data = {
      allowedChatIds: Array.from(allowedChatIds),
      commandSettings
    };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.error('Error saving config:', e);
  }
}

function sendTelegramRequest(method, payload) {
  return new Promise((resolve, reject) => {
    const dataStr = JSON.stringify(payload);
    const req = https.request(
      `https://api.telegram.org/bot${BOT_TOKEN}/${method}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(dataStr)
        },
        timeout: 10000
      },
      (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Telegram request timeout'));
    });
    req.write(dataStr);
    req.end();
  });
}

async function sendMessage(chatId, text, replyMarkup = null, parseMode = 'HTML') {
  try {
    const payload = { chat_id: chatId, text: text, parse_mode: parseMode };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    return await sendTelegramRequest('sendMessage', payload);
  } catch (e) {
    console.error(`Failed to send Telegram message to ${chatId}:`, e.message);
  }
}

async function deleteMessage(chatId, messageId) {
  if (!messageId) return;
  try {
    await sendTelegramRequest('deleteMessage', { chat_id: chatId, message_id: messageId });
  } catch (e) {}
}

async function editMessageText(chatId, messageId, text, parseMode = 'HTML') {
  try {
    await sendTelegramRequest('editMessageText', {
      chat_id: chatId, message_id: messageId, text: text, parse_mode: parseMode
    });
  } catch (e) {
    console.error('Error editing message text:', e.message);
  }
}

async function answerCallbackQuery(callbackQueryId, text) {
  try {
    await sendTelegramRequest('answerCallbackQuery', {
      callback_query_id: callbackQueryId, text: text
    });
  } catch (e) {
    console.error('Error answering callback query:', e.message);
  }
}

async function pushAlertToAll(text) {
  for (const chatId of allowedChatIds) {
    await sendMessage(chatId, text);
  }
}

/**
 * Escape HTML special characters for safe Telegram rendering
 */
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Push Task Completion Notification with rich, detailed response snippet
 */
async function pushCompletionNotice({ agent, title, summary }) {
  const rawSnippet = summary ? String(summary).trim() : 'Đã hoàn thành xong công việc.';
  const cleanSnippet = escapeHtml(rawSnippet.substring(0, 1500));
  const safeTitle = escapeHtml(title ? title.substring(0, 80) : 'Active Task');

  const text = `🎉 <b>TASK HOÀN THÀNH (${agent})</b>\n\n` +
    `📌 <b>Prompt / Tiêu đề:</b>\n<code>${safeTitle}</code>\n\n` +
    `📝 <b>Kết quả thực thi chi tiết:</b>\n` +
    `<pre>${cleanSnippet}</pre>\n\n` +
    `⏰ Thời gian: <code>${new Date().toLocaleTimeString()}</code>`;
  await pushAlertToAll(text);
}

async function pushApprovalRequest({ reqId, agent, details, onApprove, onReject }) {
  if (!commandSettings.enableApproveCmd) return;
  pendingApprovals.set(reqId, { onApprove, onReject, details, agent });

  const text = `⚠️ <b>YÊU CẦU XÁC NHẬN THAO TÁC (${agent})</b>\n\n` +
    `📝 Chi tiết: <code>${escapeHtml(details)}</code>\n` +
    `⏰ Thời gian: <code>${new Date().toLocaleTimeString()}</code>\n\n` +
    `<i>Vui lòng chọn Đồng Ý hoặc Từ Chối dưới đây:</i>`;

  const inlineKeyboard = {
    inline_keyboard: [
      [
        { text: '✅ Đồng Ý (Approve)', callback_data: `approve:${reqId}` },
        { text: '❌ Từ Chối (Reject)', callback_data: `reject:${reqId}` }
      ]
    ]
  };

  for (const chatId of allowedChatIds) {
    await sendMessage(chatId, text, inlineKeyboard);
  }
}

function formatCountdown(seconds) {
  if (!seconds || seconds <= 0) return 'Đã Reset';
  const days = Math.floor(seconds / 86400);
  const hrs = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);

  if (days > 0) return `${days}d ${hrs}h ${mins}m`;
  return `${hrs}h ${mins}m`;
}

async function handleCallbackQuery(cb) {
  if (!commandSettings.enableApproveCmd) {
    return await answerCallbackQuery(cb.id, '⚠️ Chức năng Duyệt xác nhận đã bị tắt trong Cấu hình.');
  }

  const callbackQueryId = cb.id;
  const data = cb.data || '';
  const chatId = cb.message.chat.id;
  const messageId = cb.message.message_id;

  if (data.startsWith('approve:') || data.startsWith('reject:')) {
    const [action, reqId] = data.split(':');
    const pending = pendingApprovals.get(reqId);

    if (!pending) {
      await answerCallbackQuery(callbackQueryId, '⚠️ Yêu cầu đã hết hạn hoặc đã được xử lý.');
      return await editMessageText(chatId, messageId, `<i>Yêu cầu (${reqId}) đã được xử lý trước đó.</i>`);
    }

    pendingApprovals.delete(reqId);

    if (action === 'approve') {
      await answerCallbackQuery(callbackQueryId, '✅ Đã chấp thuận thao tác!');
      if (typeof pending.onApprove === 'function') pending.onApprove();
      await editMessageText(chatId, messageId, `✅ <b>ĐÃ ĐỒNG Ý THAO TÁC (${pending.agent})</b>\n\n📝 Chi tiết: <code>${escapeHtml(pending.details)}</code>\n<i>Thao tác đã được xác nhận qua Telegram.</i>`);
    } else {
      await answerCallbackQuery(callbackQueryId, '❌ Đã từ chối thao tác!');
      if (typeof pending.onReject === 'function') pending.onReject();
      await editMessageText(chatId, messageId, `❌ <b>ĐÃ TỪ CHỐI THAO TÁC (${pending.agent})</b>\n\n📝 Chi tiết: <code>${escapeHtml(pending.details)}</code>\n<i>Thao tác đã bị từ chối qua Telegram.</i>`);
    }
  }
}

async function handleCommand(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();

  if (text.startsWith('/start') || text.startsWith('/pair')) {
    allowedChatIds.add(chatId);
    saveConfig();
    const welcome = `<b>✅ Kết nối thành công với Máy tính!</b>\n\n` +
      `Bot đã nhận diện Chat ID của bạn (<code>${chatId}</code>).\n` +
      `Bạn hiện có thể xem Quota, điều khiển Agent, xem Lịch sử hội thoại Session từ xa.\n\n` +
      `Gõ <b>/help</b> để xem danh sách tất cả các lệnh.`;
    return await sendMessage(chatId, welcome);
  }

  if (!allowedChatIds.has(chatId)) {
    const errorMsg = `⚠️ <b>Chưa được cấp quyền access!</b>\n` +
      `Gõ <code>/start</code> để đăng ký kết nối với ứng dụng Agent Quota trên máy tính.`;
    return await sendMessage(chatId, errorMsg);
  }

  if (text === '/help') {
    const helpMsg = `<b>🤖 Danh sách lệnh điều khiển & Session Agent:</b>\n\n` +
      `📊 <b>Tra cứu Quota:</b>\n` +
      `• <b>/quota</b> hoặc <b>/status</b>: Xem Quota & countdown.\n` +
      `• <b>/models</b>: Xem % dung lượng mỗi Model.\n\n` +
      `⚡ <b>Điều khiển Agent từ xa:</b>\n` +
      `• <b>/codex &lt;prompt&gt;</b>: Chạy prompt mới với Codex.\n` +
      `• <b>/agy &lt;prompt&gt;</b>: Chạy prompt mới với Antigravity (agy).\n\n` +
      `📂 <b>Quản lý Session & Hội thoại:</b>\n` +
      `• <b>/sessions</b>: Danh sách session.\n` +
      `• <b>/view &lt;session_id&gt;</b>: Xem chi tiết hội thoại của Session.\n` +
      `• <b>/codex_resume &lt;prompt&gt;</b>: Tiếp tục phiên Codex.\n` +
      `• <b>/agy_resume &lt;prompt&gt;</b>: Tiếp tục phiên Antigravity.`;
    return await sendMessage(chatId, helpMsg);
  }

  // Quota commands
  if (text === '/quota' || text === '/status' || text === '/models') {
    if (!commandSettings.enableQuotaCmd) {
      return await sendMessage(chatId, '⚠️ Chức năng tra cứu Quota qua Telegram đã bị tắt trong Cấu hình.');
    }
    if (text === '/quota' || text === '/status') {
      const waitMsg = await sendMessage(chatId, '⏳ <i>Đang kiểm tra dữ liệu Quota từ máy tính...</i>');
      const [codex, ag] = await Promise.all([fetchCodexQuota(), fetchAntigravityQuota()]);
      const nowSec = Math.floor(Date.now() / 1000);
      let codexResetStr = codex.resetsAt ? formatCountdown(codex.resetsAt - nowSec) : '--';
      let codexText = `<b>⚡ OpenAI Codex (${codex.planType || 'PLUS'}):</b>\n` +
        `• Quota còn lại: <b>${codex.remainingPercent ?? 'N/A'}%</b> (Đã dùng ${codex.usedPercent}%)\n` +
        `• Reset Tuần: <code>${codexResetStr}</code>\n` +
        `• Reset Credit: <b>${codex.creditsAvailable} lượt</b>\n`;
      let gemini5hStr = (ag.quota5h?.gemini?.resetsAt) ? formatCountdown(ag.quota5h.gemini.resetsAt - nowSec) : 'Chưa dùng';
      let other5hStr = (ag.quota5h?.other?.resetsAt) ? formatCountdown(ag.quota5h.other.resetsAt - nowSec) : 'Chưa dùng';
      let weeklyStr = (ag.quota7d?.resetsAt) ? formatCountdown(ag.quota7d.resetsAt - nowSec) : '--';
      let agText = `<b>🌌 Google Antigravity:</b>\n` +
        `• Dung lượng chung: <b>${ag.remainingPercent ?? 'N/A'}%</b>\n` +
        `• Gemini (5h): <b>${ag.quota5h?.gemini?.remainingPercent ?? '--'}%</b> (Reset: <code>${gemini5hStr}</code>)\n` +
        `• Claude/Khác (5h): <b>${ag.quota5h?.other?.remainingPercent ?? '--'}%</b> (Reset: <code>${other5hStr}</code>)\n` +
        `• Quota Tuần (7d): <b>${ag.quota7d?.remainingPercent ?? '--'}%</b> (Reset: <code>${weeklyStr}</code>)\n`;
      if (waitMsg?.result) await deleteMessage(chatId, waitMsg.result.message_id);
      return await sendMessage(chatId, `📊 <b>BÁO CÁO AGENT QUOTA LIMIT</b>\n\n` + codexText + `\n` + agText);
    }
    if (text === '/models') {
      const waitMsg = await sendMessage(chatId, '⏳ <i>Đang tải danh sách Models từ Antigravity...</i>');
      const ag = await fetchAntigravityQuota();
      let msgText = `<b>🤖 CHI TIẾT DUNG LƯỢNG MỖI MODEL</b>\n\n`;
      if (ag.geminiModels?.length > 0) {
        msgText += `<b>♊ Google Gemini Models:</b>\n`;
        ag.geminiModels.slice(0, 10).forEach(m => msgText += `• <code>${escapeHtml(m.name)}</code>: <b>${m.remainingPercent}%</b>\n`);
      }
      if (ag.otherModels?.length > 0) {
        msgText += `\n<b>✴️ Claude & Model Khác:</b>\n`;
        ag.otherModels.forEach(m => msgText += `• <code>${escapeHtml(m.name)}</code>: <b>${m.remainingPercent}%</b>\n`);
      }
      if (waitMsg?.result) await deleteMessage(chatId, waitMsg.result.message_id);
      return await sendMessage(chatId, msgText);
    }
  }

  // Session view history command
  if (text.startsWith('/view') || text.startsWith('/history') || text.startsWith('/view_session')) {
    if (!commandSettings.enableSessionCmd) {
      return await sendMessage(chatId, '⚠️ Chức năng xem lịch sử Session đã bị tắt trong Cấu hình.');
    }

    const spaceIdx = text.indexOf(' ');
    const targetId = spaceIdx !== -1 ? text.substring(spaceIdx + 1).trim() : null;

    const waitMsg = await sendMessage(chatId, '⏳ <i>Đang tải lịch sử hội thoại session...</i>');

    const result = getSessionHistory(targetId, 6);
    if (waitMsg?.result) await deleteMessage(chatId, waitMsg.result.message_id);

    if (!result.turns || result.turns.length === 0) {
      return await sendMessage(chatId, `⚠️ Không tìm thấy tệp hội thoại cho Session: <code>${targetId || 'gần nhất'}</code>`);
    }

    let report = `💬 <b>LỊCH SỬ HỘI THOẠI SESSION</b>\n` +
      `🤖 Agent: <b>${escapeHtml(result.agent)}</b>\n` +
      `📌 Tiêu đề: <b>${escapeHtml(result.title)}</b>\n` +
      `🔑 Session ID: <code>${result.targetId}</code>\n\n`;

    result.turns.forEach(([sender, msg]) => {
      report += `<b>${escapeHtml(sender)}:</b>\n<pre>${escapeHtml(msg)}</pre>\n\n`;
    });

    report += `💡 <i>Mẹo: Gõ <b>/codex_resume &lt;prompt&gt;</b> hoặc <b>/agy_resume &lt;prompt&gt;</b> để tiếp tục tương tác với Session này!</i>`;
    return await sendMessage(chatId, report);
  }

  // Session list & resume commands
  if (text === '/sessions' || text === '/session_list' || text.startsWith('/codex_resume') || text.startsWith('/agy_resume') || text.startsWith('/archive_codex') || text.startsWith('/delete_codex')) {
    if (!commandSettings.enableSessionCmd) {
      return await sendMessage(chatId, '⚠️ Chức năng quản lý Session qua Telegram đã bị tắt trong Cấu hình.');
    }
    if (text === '/sessions' || text === '/session_list') {
      const waitMsg = await sendMessage(chatId, '⏳ <i>Đang truy vấn danh sách Session...</i>');
      const codexSessions = getCodexSessions(4);
      const agSessions = getAntigravitySessions(4);
      let report = `<b>📂 TRẠNG THÁI SESSIONS & CONVERSATIONS</b>\n\n<b>⚡ OpenAI Codex Sessions:</b>\n`;
      codexSessions.forEach((s, idx) => {
        report += `${idx + 1}. ${s.isActive ? '🟢 <b>[ĐANG HOẠT ĐỘNG]</b>' : '⚪ <i>[Lịch sử]</i>'} <b>${escapeHtml(s.title)}</b>\n   • ID: <code>${s.id}</code>\n   • Thư mục: <code>${escapeHtml(s.cwd)}</code> | Ngày: <i>${s.updatedAt}</i>\n`;
      });
      report += `\n<b>🌌 Antigravity Conversations:</b>\n`;
      agSessions.forEach((s, idx) => {
        report += `${idx + 1}. ${s.isActive ? '🟢 <b>[ĐANG HOẠT ĐỘNG]</b>' : '⚪ <i>[Lịch sử]</i>'} <b>${escapeHtml(s.title)}</b>\n   • ID: <code>${s.id}</code> | Ngày: <i>${s.updatedAt}</i>\n`;
      });
      report += `\n💡 <i>Gõ <b>/view &lt;id&gt;</b> để xem lại cuộc hội thoại của bất kỳ session nào!</i>`;
      if (waitMsg?.result) await deleteMessage(chatId, waitMsg.result.message_id);
      return await sendMessage(chatId, report);
    }
  }

  // Execution commands
  const isCodex = text.startsWith('/codex');
  const isAgy = text.startsWith('/agy') || text.startsWith('/antigravity') || text.startsWith('/gemini');
  if (isCodex || isAgy) {
    if (!commandSettings.enableExecCmd) {
      return await sendMessage(chatId, '⚠️ Chức năng điều khiển chạy prompt từ xa qua Telegram đã bị tắt trong Cấu hình.');
    }
    const prefixLen = text.indexOf(' ');
    const prompt = prefixLen !== -1 ? text.substring(prefixLen + 1).trim() : '';
    if (!prompt) return await sendMessage(chatId, '⚠️ Vui lòng nhập prompt.');

    const targetAgent = isCodex ? 'Codex CLI' : 'Antigravity CLI';
    const waitMsg = await sendMessage(chatId, `⏳ <i>Đang gửi yêu cầu tới ${targetAgent}...</i>\nPrompt: <code>${escapeHtml(prompt)}</code>`);

    const cmd = isCodex ? 'codex' : 'agy';
    const args = isCodex ? ['exec', prompt] : ['--print', prompt];

    try {
      const child = spawn(cmd, args);
      let output = '';
      child.stdout.on('data', d => output += d.toString());
      child.stderr.on('data', d => output += d.toString());
      child.on('close', async () => {
        if (waitMsg?.result) await deleteMessage(chatId, waitMsg.result.message_id);
        const cleanOut = output.substring(0, 3500) || 'Không có kết quả trả về.';
        await pushCompletionNotice({ agent: targetAgent, title: prompt.substring(0, 50), summary: cleanOut });
      });
    } catch (err) {
      if (waitMsg?.result) await deleteMessage(chatId, waitMsg.result.message_id);
      await sendMessage(chatId, `❌ Lỗi khi thực thi: ${err.message}`);
    }
    return;
  }

  await sendMessage(chatId, '❓ Lệnh không hợp lệ. Gõ <b>/help</b> để xem các lệnh hỗ trợ.');
}

async function pollTelegramUpdates() {
  if (isPolling) return;
  isPolling = true;

  try {
    const res = await sendTelegramRequest('getUpdates', { offset: lastUpdateId + 1, timeout: 3 });
    if (res.ok && Array.isArray(res.result)) {
      for (const update of res.result) {
        lastUpdateId = update.update_id;
        if (processedUpdateIds.has(update.update_id)) continue;
        processedUpdateIds.add(update.update_id);
        if (processedUpdateIds.size > 200) {
          const first = processedUpdateIds.values().next().value;
          processedUpdateIds.delete(first);
        }
        if (update.callback_query) await handleCallbackQuery(update.callback_query);
        else if (update.message) await handleCommand(update.message);
      }
    }
  } catch (err) {} finally {
    isPolling = false;
    pollTimer = setTimeout(pollTelegramUpdates, 1000);
  }
}

function startTelegramBot() {
  loadConfig();
  console.log('[Telegram Bot] Starting service...');
  if (pollTimer) clearTimeout(pollTimer);
  isPolling = false;
  pollTelegramUpdates();
}

module.exports = {
  startTelegramBot,
  pushAlertToAll,
  sendMessage,
  pushApprovalRequest,
  pushCompletionNotice
};
