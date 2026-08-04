const { execSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

/**
 * Reads recent Codex sessions from ~/.codex/state_5.sqlite
 */
function getCodexSessions(limit = 5) {
  try {
    const dbPath = path.join(os.homedir(), '.codex/state_5.sqlite');
    if (!fs.existsSync(dbPath)) return [];

    const pyCmd = `python3 -c "import sqlite3, json, os; conn=sqlite3.connect('${dbPath}'); cur=conn.cursor(); rows=cur.execute('SELECT id, COALESCE(NULLIF(title, \\\"\\\"), NULLIF(name, \\\"\\\"), preview, first_user_message, \\\"Untitled Session\\\"), cwd, datetime(updated_at, \\\"unixepoch\\\") FROM threads WHERE archived=0 ORDER BY updated_at DESC LIMIT ${limit}').fetchall(); print(json.dumps(rows))"`;
    const res = execSync(pyCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    const parsed = JSON.parse(res.trim());

    return parsed.map(([id, title, cwd, updatedAt], idx) => ({
      id,
      title: title ? title.trim().substring(0, 60) : 'Untitled Session',
      cwd: cwd ? path.basename(cwd) : '',
      updatedAt,
      isActive: idx === 0
    }));
  } catch (err) {
    console.error('Error fetching Codex sessions:', err.message);
    return [];
  }
}

/**
 * Reads recent Antigravity conversations from ~/.gemini/antigravity-cli/conversation_summaries.db
 */
function getAntigravitySessions(limit = 5) {
  try {
    const dbPath = path.join(os.homedir(), '.gemini/antigravity-cli/conversation_summaries.db');
    if (!fs.existsSync(dbPath)) return [];

    const pyCmd = `python3 -c "import sqlite3, json, os; conn=sqlite3.connect('${dbPath}'); cur=conn.cursor(); rows=cur.execute('SELECT conversation_id, COALESCE(NULLIF(preview, \\\"\\\"), NULLIF(title, \\\"\\\"), \\\"Untitled Conversation\\\"), last_modified_time, not_fully_idle FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT ${limit}').fetchall(); print(json.dumps(rows))"`;
    const res = execSync(pyCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    const parsed = JSON.parse(res.trim());

    return parsed.map(([id, preview, updatedAt, notFullyIdle], idx) => ({
      id,
      title: preview ? preview.trim().substring(0, 60) : 'Untitled Conversation',
      updatedAt: updatedAt ? updatedAt.split('.')[0].replace('T', ' ') : '',
      isActive: notFullyIdle === 1 || idx === 0
    }));
  } catch (err) {
    console.error('Error fetching Antigravity sessions:', err.message);
    return [];
  }
}

/**
 * Get detailed conversation history for a specific session ID (Codex or Antigravity)
 */
function getSessionHistory(targetId = null, maxTurns = 6) {
  try {
    // Escape targetId for python script safety
    const safeId = targetId ? String(targetId).replace(/['"]/g, '') : '';
    
    const pyScript = `python3 -c "
import os, json, re, sqlite3

target_id = '${safeId}'
agent_name = 'Unknown'
session_title = 'Active Session'
turns = []

# Try Antigravity first
ag_db = os.path.expanduser('~/.gemini/antigravity-cli/conversation_summaries.db')
if os.path.exists(ag_db):
    conn = sqlite3.connect(ag_db)
    cur = conn.cursor()
    if not target_id:
        row = cur.execute('SELECT conversation_id, preview FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 1').fetchone()
        if row: target_id, session_title = row[0], row[1]
    else:
        row = cur.execute('SELECT preview FROM conversation_summaries WHERE conversation_id=?', (target_id,)).fetchone()
        if row: session_title = row[0]

    if target_id:
        ag_path = os.path.expanduser(f'~/.gemini/antigravity-cli/brain/{target_id}/.system_generated/logs/transcript.jsonl')
        if os.path.exists(ag_path):
            agent_name = 'Antigravity (agy)'
            with open(ag_path, 'r', encoding='utf-8') as f:
                for line in f:
                    try:
                        data = json.loads(line)
                        tp = data.get('type')
                        if tp == 'USER_INPUT':
                            raw = data.get('content', '')
                            m = re.search(r'<USER_REQUEST>(.*?)</USER_REQUEST>', raw, re.DOTALL)
                            clean = m.group(1).strip() if m else raw.strip()
                            if clean: turns.append(('👤 User', clean[:400]))
                        elif tp == 'PLANNER_RESPONSE':
                            clean = data.get('content', '').strip()
                            if clean: turns.append(('🌌 Antigravity', clean[:400]))
                    except: pass

# Try Codex if not found in AG
if not turns:
    codex_db = os.path.expanduser('~/.codex/state_5.sqlite')
    if os.path.exists(codex_db):
        conn = sqlite3.connect(codex_db)
        cur = conn.cursor()
        if not target_id:
            row = cur.execute('SELECT id, COALESCE(title, name, first_user_message), rollout_path FROM threads WHERE archived=0 ORDER BY updated_at DESC LIMIT 1').fetchone()
            if row: target_id, session_title, rpath = row[0], row[1], row[2]
        else:
            row = cur.execute('SELECT rollout_path, COALESCE(title, name, first_user_message) FROM threads WHERE id=?', (target_id,)).fetchone()
            if row: rpath, session_title = row[0], row[1]
            else: rpath = None

        if rpath and os.path.exists(rpath):
            agent_name = 'OpenAI Codex'
            with open(rpath, 'r', encoding='utf-8') as f:
                for line in f:
                    try:
                        data = json.loads(line)
                        tp = data.get('type')
                        payload = data.get('payload', {})
                        if tp == 'event_msg':
                            msg_tp = payload.get('type')
                            if msg_tp == 'user_message':
                                turns.append(('👤 User', payload.get('text', '')[:400]))
                            elif msg_tp == 'agent_message':
                                turns.append(('⚡ Codex', payload.get('message', '')[:400]))
                        elif tp == 'response_item' and payload.get('type') == 'message':
                            turns.append(('⚡ Codex', str(payload.get('content'))[:400]))
                    except: pass

print(json.dumps({
    'targetId': target_id,
    'agent': agent_name,
    'title': session_title or 'Untitled Session',
    'turns': turns[-${maxTurns}:]
}))
"`;

    const res = execSync(pyScript, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    return JSON.parse(res.trim());
  } catch (err) {
    console.error('Error fetching session history:', err.message);
    return { targetId, agent: 'Unknown', title: 'Error', turns: [] };
  }
}

module.exports = {
  getCodexSessions,
  getAntigravitySessions,
  getSessionHistory
};
