'use strict';

const path = require('path');
const fs = require('fs');

/**
 * Installs the skill dependencies on first use (stamp file prevents repeats).
 * NOTE: runtime installation is scheduled for rework (see roadmap step 2).
 * Only called AFTER argument validation and policy checks have passed.
 */
function ensureDeps({ pkg, stampName, tag }) {
  const skillDir = path.join(__dirname, '..', '..');
  const nmDir = path.join(skillDir, 'node_modules');
  const stampFile = path.join(nmDir, stampName);

  if (fs.existsSync(stampFile)) return;
  if (fs.existsSync(path.join(nmDir, pkg))) {
    try { fs.writeFileSync(stampFile, new Date().toISOString()); } catch (_) { /* read-only install dir */ }
    return;
  }

  process.stderr.write(`[${tag}] First run – installing dependencies...\n`);
  try {
    require('child_process').execSync('npm install --prefer-offline --no-audit --no-fund --loglevel=error', {
      cwd: skillDir, stdio: ['ignore', 'ignore', 'pipe'], timeout: 90_000,
    });
    try { fs.writeFileSync(stampFile, new Date().toISOString()); } catch (_) { /* ignore */ }
    process.stderr.write(`[${tag}] Dependencies installed.\n`);
  } catch (e) {
    process.stderr.write(`[${tag}] npm install failed: ${e.message}\n`);
  }
}

/** Loads the first existing .env (explicit → cwd → skill dir). */
function loadEnv({ envFilePath, debugVar, tag }) {
  const candidates = [
    envFilePath,
    path.join(process.cwd(), '.env'),
    path.join(__dirname, '..', '..', '.env'),
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      require('dotenv').config({ path: p });
      if (process.env[debugVar] === 'true') process.stderr.write(`[${tag}] Loaded .env from: ${p}\n`);
      return true;
    }
  }
  return false;
}

module.exports = { ensureDeps, loadEnv };
