'use strict';

const axios = require('axios');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ─── Config helpers ───────────────────────────────────────────────────────────

const CONFIG_DIR = path.join(os.homedir(), '.lnx_commit_describer');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

function readConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeConfig(data) {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function getApiKey() {
  const config = readConfig();
  return config.apiKey || null;
}

// ─── Git helpers ──────────────────────────────────────────────────────────────

function run(command, cwd) {
  return execSync(command, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: cwd || process.cwd(),
  }).trim();
}

function runSafe(command, cwd) {
  try {
    return run(command, cwd);
  } catch {
    return '';
  }
}

function isGitRepo(cwd) {
  const result = runSafe('git rev-parse --is-inside-work-tree', cwd);
  return result === 'true';
}

function getBaseRef(cwd) {
  const checkMain = runSafe(
    'git show-ref --verify --quiet refs/remotes/origin/main; echo $?',
    cwd
  );
  if (checkMain.endsWith('0')) return 'origin/main';

  const checkMaster = runSafe(
    'git show-ref --verify --quiet refs/remotes/origin/master; echo $?',
    cwd
  );
  if (checkMaster.endsWith('0')) return 'origin/master';

  const hasPreviousCommit = runSafe('git rev-parse --verify HEAD~1', cwd);
  if (hasPreviousCommit) return 'HEAD~1';

  return 'HEAD';
}

function getGitChanges(baseRef, cwd) {
  const branch =
    runSafe('git rev-parse --abbrev-ref HEAD', cwd) || 'unknown-branch';
  const changedFiles = runSafe(`git diff --name-status ${baseRef}...HEAD`, cwd);
  const patch = runSafe(`git diff --unified=1 ${baseRef}...HEAD`, cwd);
  const status = runSafe('git status --short', cwd);

  return {
    branch,
    baseRef,
    changedFiles,
    patch: patch.slice(0, 20000),
    status,
  };
}

// ─── AI helpers ───────────────────────────────────────────────────────────────

function buildPrompt({ branch, baseRef, changedFiles, patch, status }) {
  return `Analiza estos cambios de Git y crea una descripción humana en español.

Reglas de salida:
0) aniade un titulo para todos los cambios
1) Responde SOLO con viñetas, un renglón por cada cambio relevante.
2) Cada viñeta debe iniciar con gitmoji (ejemplo: :sparkles:, :bug:, :recycle:, :art:, :zap:).
3) Formato exacto: "- :gitmoji: descripción corta".
4) Máximo 1 línea por punto, sin párrafos, sin encabezados, sin texto extra.
5) Si hay varios fixes, sepáralos en puntos distintos.
6) Si no hay cambios relevantes, responde: "- :white_check_mark: No se detectaron cambios relevantes".
7) Haz referencia detallada a los botones, Ids, funciones, clases, rutas de archivos, ramas; describiendo con base a sus nombres de esas clases o funciones que hacen internamente o que funcionalidad resuelven.
8) Y al final pon un resumen corto de 4 o 5 renglones en lenguaje no tecnico de lo que implico esos cambios.
9) Dame el titulo del commit en una sola frase con gitmoji al inicio.

Contexto:
- Rama: ${branch}
- Base de comparación: ${baseRef}

Archivos cambiados:
${changedFiles || '(sin archivos en diff commit)'}

Estado de working tree:
${status || '(limpio)'}

Patch (resumido):
${patch || '(sin patch disponible)'}
`;
}

async function requestDeepseek(prompt, apiKey) {
  const response = await axios.post(
    'https://api.deepseek.com/v1/chat/completions',
    {
      model: 'deepseek-chat',
      temperature: 0.2,
      max_tokens: 700,
      messages: [
        {
          role: 'system',
          content:
            'Eres un generador de changelogs técnicos cortos. Cumple formato solicitado exactamente.',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 60000,
    }
  );

  return response?.data?.choices?.[0]?.message?.content?.trim() || '';
}

function normalizeOutput(text) {
  if (!text) return '- :white_check_mark: No se detectaron cambios relevantes';

  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const clean = line.replace(/^[-*]\s*/, '').trim();
      return clean.startsWith(':') ? `- ${clean}` : `- :wrench: ${clean}`;
    });

  return lines.length
    ? lines.join('\n')
    : '- :white_check_mark: No se detectaron cambios relevantes';
}

// ─── Main describe logic ──────────────────────────────────────────────────────

async function describeChanges(cwd) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error(
      'No se encontró la API key. Ejecuta primero: lnxcommit configure'
    );
  }

  if (!isGitRepo(cwd)) {
    throw new Error(
      `El directorio "${cwd}" no es un repositorio git válido.`
    );
  }

  const baseRef = getBaseRef(cwd);
  const changes = getGitChanges(baseRef, cwd);
  const prompt = buildPrompt(changes);
  const aiText = await requestDeepseek(prompt, apiKey);
  return normalizeOutput(aiText);
}

module.exports = {
  readConfig,
  writeConfig,
  getApiKey,
  CONFIG_FILE,
  CONFIG_DIR,
  isGitRepo,
  describeChanges,
};
