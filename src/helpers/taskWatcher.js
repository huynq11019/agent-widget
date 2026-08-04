const { execSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

let agLastIdleMap = new Map();
let codexTaskCountMap = new Map();

let isWatching = false;
let watchTimer = null;

const AG_DB = path.join(os.homedir(), '.gemini/antigravity-cli/conversation_summaries.db');
const CODEX_DB = path.join(os.homedir(), '.codex/state_5.sqlite');

/**
 * Start background watcher for local AI agent task completions using Python sqlite3
 * Ensures notifications are sent ONLY when a prompt is TRULY COMPLETED (task_complete)
 */
function startTaskWatcher(onTaskCompleted) {
  if (isWatching) return;
  isWatching = true;

  initBaseline();

  watchTimer = setInterval(() => {
    checkTaskCompletions(onTaskCompleted);
  }, 4000);
}

function initBaseline() {
  try {
    if (fs.existsSync(AG_DB)) {
      const pyCmd = `python3 -c "
import sqlite3, json
conn = sqlite3.connect('${AG_DB}')
cur = conn.cursor()
rows = cur.execute('SELECT conversation_id, not_fully_idle FROM conversation_summaries').fetchall()
print(json.dumps(rows))
"`;
      const res = execSync(pyCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
      const parsed = JSON.parse(res.trim());
      parsed.forEach(([id, idle]) => agLastIdleMap.set(id, idle));
    }

    if (fs.existsSync(CODEX_DB)) {
      const pyCmd = `python3 -c "
import sqlite3, json, os
conn = sqlite3.connect('${CODEX_DB}')
cur = conn.cursor()
rows = cur.execute('SELECT id, rollout_path FROM threads WHERE archived=0').fetchall()
result = []
for r in rows:
    cid, rpath = r[0], r[1]
    count = 0
    if rpath and os.path.exists(rpath):
        with open(rpath, 'r', encoding='utf-8') as f:
            for line in f:
                if '\"type\":\"task_complete\"' in line or '\"type\": \"task_complete\"' in line:
                    count += 1
    result.append((cid, count))
print(json.dumps(result))
"`;
      const res = execSync(pyCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
      const parsed = JSON.parse(res.trim());
      parsed.forEach(([id, count]) => codexTaskCountMap.set(id, count));
    }
  } catch (e) {
    console.error('TaskWatcher init error:', e.message);
  }
}

function checkTaskCompletions(onTaskCompleted) {
  // Check Antigravity DB
  try {
    if (fs.existsSync(AG_DB)) {
      const pyCmd = `python3 -c "
import sqlite3, json, os
conn = sqlite3.connect('${AG_DB}')
cur = conn.cursor()
rows = cur.execute('SELECT conversation_id, COALESCE(preview, title, \\\"Active Task\\\"), not_fully_idle FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 5').fetchall()
result = []
for r in rows:
    cid, title, idle = r[0], r[1], r[2]
    snippet = ''
    tpath = os.path.expanduser(f'~/.gemini/antigravity-cli/brain/{cid}/.system_generated/logs/transcript.jsonl')
    if os.path.exists(tpath):
        with open(tpath, 'r', encoding='utf-8') as f:
            for line in f:
                try:
                    d = json.loads(line)
                    if d.get('type') == 'PLANNER_RESPONSE':
                        c = d.get('content', '').strip()
                        if c: snippet = c
                except: pass
    result.append((cid, title, idle, snippet[:1200]))
print(json.dumps(result))
"`;
      const res = execSync(pyCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
      const parsed = JSON.parse(res.trim());

      parsed.forEach(([id, preview, idle, snippet]) => {
        const prevIdle = agLastIdleMap.get(id);

        if (prevIdle === 1 && idle === 0) {
          if (typeof onTaskCompleted === 'function') {
            onTaskCompleted({
              agent: 'Antigravity (agy)',
              title: preview ? preview.substring(0, 60) : 'Active Task',
              summary: snippet
            });
          }
        }
        agLastIdleMap.set(id, idle);
      });
    }
  } catch (e) {
    // Ignore transient errors
  }

  // Check Codex DB
  try {
    if (fs.existsSync(CODEX_DB)) {
      const pyCmd = `python3 -c "
import sqlite3, json, os
conn = sqlite3.connect('${CODEX_DB}')
cur = conn.cursor()
rows = cur.execute('SELECT id, COALESCE(NULLIF(title, \\\"\\\"), NULLIF(name, \\\"\\\"), preview, first_user_message, \\\"Active Task\\\"), rollout_path FROM threads WHERE archived=0 ORDER BY updated_at DESC LIMIT 3').fetchall()
result = []
for r in rows:
    cid, title, rpath = r[0], r[1], r[2]
    task_count = 0
    final_msg = ''
    if rpath and os.path.exists(rpath):
        with open(rpath, 'r', encoding='utf-8') as f:
            for line in f:
                try:
                    d = json.loads(line)
                    tp = d.get('type')
                    p = d.get('payload', {})
                    if tp == 'event_msg':
                        ptp = p.get('type')
                        if ptp == 'agent_message':
                            final_msg = p.get('message', '')
                        elif ptp == 'task_complete':
                            task_count += 1
                    elif tp == 'response_item' and p.get('type') == 'message':
                        content = p.get('content', [])
                        if isinstance(content, list):
                            txts = [c.get('text', '') for c in content if isinstance(c, dict) and c.get('type') == 'output_text']
                            if txts: final_msg = ' '.join(txts)
                except: pass
    result.append((cid, title, task_count, final_msg[:1200]))
print(json.dumps(result))
"`;
      const res = execSync(pyCmd, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
      const parsed = JSON.parse(res.trim());

      parsed.forEach(([id, title, count, snippet]) => {
        const prevCount = codexTaskCountMap.get(id);

        if (prevCount !== undefined && count > prevCount) {
          if (typeof onTaskCompleted === 'function') {
            onTaskCompleted({
              agent: 'OpenAI Codex',
              title: title ? title.substring(0, 60) : 'Active Task',
              summary: snippet || 'Đã hoàn thành xong prompt trên máy tính.'
            });
          }
        }
        codexTaskCountMap.set(id, count);
      });
    }
  } catch (e) {
    // Ignore transient errors
  }
}

module.exports = {
  startTaskWatcher
};
