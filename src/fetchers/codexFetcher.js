const { spawn } = require('child_process');

/**
 * Fetches rate limit and quota information for OpenAI Codex
 * via `codex app-server --stdio` JSON-RPC `account/rateLimits/read`.
 */
async function fetchCodexQuota() {
  return new Promise((resolve) => {
    let proc;
    let finished = false;
    const timeout = setTimeout(() => {
      if (!finished) {
        finished = true;
        if (proc) proc.kill();
        resolve({
          agent: 'codex',
          name: 'Codex',
          error: 'Timeout connecting to Codex app-server',
          remainingPercent: null
        });
      }
    }, 8000);

    try {
      proc = spawn('codex', ['app-server', '--stdio']);
    } catch (err) {
      clearTimeout(timeout);
      return resolve({
        agent: 'codex',
        name: 'Codex',
        error: `Failed to spawn codex binary: ${err.message}`,
        remainingPercent: null
      });
    }

    let buffer = '';

    proc.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep last incomplete line

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line.trim());
          if (msg.id === 2 && (msg.result || msg.error)) {
            finished = true;
            clearTimeout(timeout);
            proc.kill();

            if (msg.error) {
              return resolve({
                agent: 'codex',
                name: 'Codex',
                error: msg.error.message || 'RPC error',
                remainingPercent: null
              });
            }

            const res = msg.result || {};
            const limits = res.rateLimits || {};
            const primary = limits.primary || {};
            const usedPercent = typeof primary.usedPercent === 'number' ? primary.usedPercent : 0;
            const remainingPercent = Math.max(0, 100 - usedPercent);
            const resetsAt = primary.resetsAt || null;
            const planType = limits.planType || 'Standard';

            const creditsSummary = res.rateLimitResetCredits || {};
            const creditsAvailable = creditsSummary.availableCount || 0;

            let status = 'healthy';
            if (remainingPercent <= 0) status = 'exceeded';
            else if (remainingPercent <= 20) status = 'warning';

            return resolve({
              agent: 'codex',
              name: 'Codex',
              planType: planType.toUpperCase(),
              remainingPercent,
              usedPercent,
              resetsAt,
              creditsAvailable,
              status,
              error: null
            });
          }
        } catch (e) {
          // ignore non-json log lines
        }
      }
    });

    proc.stderr.on('data', () => {});

    proc.on('error', (err) => {
      if (!finished) {
        finished = true;
        clearTimeout(timeout);
        resolve({
          agent: 'codex',
          name: 'Codex',
          error: `Process error: ${err.message}`,
          remainingPercent: null
        });
      }
    });

    // Send init request
    const initReq = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'AgentQuotaWidget', version: '1.0.0' } }
    };
    proc.stdin.write(JSON.stringify(initReq) + '\n');

    // Send rateLimits request
    const rateReq = {
      jsonrpc: '2.0',
      id: 2,
      method: 'account/rateLimits/read',
      params: {}
    };
    proc.stdin.write(JSON.stringify(rateReq) + '\n');
  });
}

module.exports = { fetchCodexQuota };
