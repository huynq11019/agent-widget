const { execSync } = require('child_process');
const https = require('https');
const os = require('os');
const fs = require('fs');
const path = require('path');

/**
 * Gets access token for Antigravity cross-platform (macOS / Linux / Windows)
 */
function getAntigravityToken() {
  try {
    let raw = '';
    const platform = process.platform;

    if (platform === 'darwin') {
      raw = execSync('security find-generic-password -s gemini -a antigravity -w', {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore']
      }).trim();
    } else if (platform === 'linux') {
      try {
        raw = execSync('secret-tool lookup service gemini account antigravity', {
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore']
        }).trim();
      } catch (e) {
        // Fallback: search in Linux config dirs
        const possiblePaths = [
          path.join(os.homedir(), '.config/antigravity/auth.json'),
          path.join(os.homedir(), '.gemini/antigravity-cli/auth.json')
        ];
        for (const p of possiblePaths) {
          if (fs.existsSync(p)) {
            const content = fs.readFileSync(p, 'utf8');
            const parsed = JSON.parse(content);
            return parsed.access_token || parsed.token?.access_token || null;
          }
        }
      }
    }

    if (!raw) return null;

    if (raw.startsWith('go-keyring-base64:')) {
      const b64 = raw.substring('go-keyring-base64:'.length);
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      const data = JSON.parse(decoded);
      return data.token?.access_token || null;
    } else {
      try {
        const data = JSON.parse(raw);
        return data.access_token || data.token?.access_token || null;
      } catch (e) {
        return raw; // raw access token string
      }
    }
  } catch (e) {
    return null;
  }
}

/**
 * Categorize model provider based on ID and name
 */
function getModelProvider(id, displayName) {
  const nameLower = (displayName || id).toLowerCase();
  if (nameLower.includes('claude')) return 'anthropic';
  if (nameLower.includes('gpt') || nameLower.includes('openai')) return 'openai';
  if (nameLower.includes('gemini')) return 'google';
  return 'google';
}

/**
 * Fetches available models and quota details for Google Antigravity
 * supporting 5-Hour and 7-Day (Weekly) Quota Windows
 */
async function fetchAntigravityQuota() {
  const token = getAntigravityToken();
  if (!token) {
    return {
      agent: 'antigravity',
      name: 'Antigravity',
      error: 'Chưa đăng nhập (Token không tìm thấy trong Keyring/Keychain)',
      remainingPercent: null
    };
  }

  return new Promise((resolve) => {
    const reqData = JSON.stringify({});
    const req = https.request(
      'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'antigravity-cli',
          'Content-Length': Buffer.byteLength(reqData)
        },
        timeout: 8000
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return resolve({
              agent: 'antigravity',
              name: 'Antigravity',
              error: `API HTTP ${res.statusCode}`,
              remainingPercent: null
            });
          }

          try {
            const data = JSON.parse(body);
            const rawModels = data.models || {};
            
            const geminiModels = [];
            const otherModels = [];

            let minGemini5hPercent = 100;
            let gemini5hReset = null;

            let minOther5hPercent = 100;
            let other5hReset = null;

            let overallLowest = 100;
            let weeklyReset = null;

            const nowSec = Math.floor(Date.now() / 1000);

            for (const [modelId, info] of Object.entries(rawModels)) {
              if (!info.quotaInfo) continue;
              
              const rem = info.quotaInfo.remainingFraction ?? 1.0;
              const percent = Math.round(rem * 100);
              const resetTime = info.quotaInfo.resetTime || null;
              const resetSec = resetTime ? Math.floor(new Date(resetTime).getTime() / 1000) : null;
              
              const displayName = info.displayName || modelId;
              const provider = getModelProvider(modelId, displayName);

              const modelItem = {
                id: modelId,
                name: displayName,
                provider,
                remainingPercent: percent,
                resetTime,
                resetsAt: resetSec
              };

              if (percent < overallLowest) {
                overallLowest = percent;
              }

              if (provider === 'google') {
                geminiModels.push(modelItem);
                if (percent < minGemini5hPercent) minGemini5hPercent = percent;
                if (resetSec && (!gemini5hReset || resetSec < gemini5hReset)) {
                  gemini5hReset = resetSec;
                }
              } else {
                otherModels.push(modelItem);
                if (percent < minOther5hPercent) minOther5hPercent = percent;
                if (resetSec && (!other5hReset || resetSec < other5hReset)) {
                  other5hReset = resetSec;
                }
              }
            }

            const WEEK_SEC = 7 * 86400;
            weeklyReset = nowSec + WEEK_SEC - (nowSec % WEEK_SEC);

            let status = 'healthy';
            if (overallLowest <= 0) status = 'exceeded';
            else if (overallLowest <= 20) status = 'warning';

            return resolve({
              agent: 'antigravity',
              name: 'Antigravity',
              planType: 'PRO / FREE',
              remainingPercent: overallLowest,
              status,
              quota5h: {
                gemini: {
                  remainingPercent: minGemini5hPercent,
                  resetsAt: gemini5hReset
                },
                other: {
                  remainingPercent: minOther5hPercent,
                  resetsAt: other5hReset
                }
              },
              quota7d: {
                remainingPercent: overallLowest,
                resetsAt: weeklyReset
              },
              geminiModels,
              otherModels,
              error: null
            });
          } catch (err) {
            return resolve({
              agent: 'antigravity',
              name: 'Antigravity',
              error: `Parse error: ${err.message}`,
              remainingPercent: null
            });
          }
        });
      }
    );

    req.on('error', (err) => {
      resolve({
        agent: 'antigravity',
        name: 'Antigravity',
        error: `Network error: ${err.message}`,
        remainingPercent: null
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({
        agent: 'antigravity',
        name: 'Antigravity',
        error: 'Timeout requesting Antigravity API',
        remainingPercent: null
      });
    });

    req.write(reqData);
    req.end();
  });
}

module.exports = { fetchAntigravityQuota };
