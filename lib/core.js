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
  // Refresh the index to avoid false positives caused by stale timestamps/permissions
  runSafe('git update-index --refresh', cwd);

  const branch =
    runSafe('git rev-parse --abbrev-ref HEAD', cwd) || 'unknown-branch';

  // Use diff-filter to exclude unmodified files (only Added, Copied, Deleted, Modified, Renamed, Type-changed)
  const changedFiles = runSafe(
    `git diff --name-status --diff-filter=ACDMRT ${baseRef}...HEAD`,
    cwd
  );

  // Also include staged (cached) changes not yet committed
  const stagedFiles = runSafe(
    'git diff --name-status --diff-filter=ACDMRT --cached',
    cwd
  );

  const patch = runSafe(
    `git diff --unified=1 --diff-filter=ACDMRT ${baseRef}...HEAD`,
    cwd
  );

  // Staged patch
  const stagedPatch = runSafe(
    'git diff --unified=1 --diff-filter=ACDMRT --cached',
    cwd
  );

  // Working tree status (untracked + modified not staged)
  const status = runSafe('git status --short --untracked-files=no', cwd);

  const allChangedFiles = [changedFiles, stagedFiles].filter(Boolean).join('\n').trim();
  const allPatch = [patch, stagedPatch].filter(Boolean).join('\n').trim();

  return {
    branch,
    baseRef,
    changedFiles: allChangedFiles,
    patch: allPatch.slice(0, 20000),
    status,
  };
}

// ─── AI helpers ───────────────────────────────────────────────────────────────

function buildPrompt({ branch, baseRef, changedFiles, patch, status }) {
  return `Eres un experto en análisis de código. Analiza los siguientes cambios de Git y genera una descripción técnica completa en español.

IMPORTANTE ANTES DE ANALIZAR:
- Solo describe archivos que tengan diferencias REALES de contenido en el patch (líneas con + o -).
- Ignora por completo archivos que solo cambien permisos, timestamps o metadatos (sin líneas +/- en el patch).
- Si un archivo aparece en la lista pero NO tiene diff de contenido, no lo menciones.

FORMATO DE SALIDA OBLIGATORIO (respeta este orden exacto):

LÍNEA 1 — TÍTULO DEL COMMIT:
Una sola línea con este formato exacto: "TÍTULO: :gitmoji: <descripción concisa del conjunto de cambios>"

LÍNEA 2 — vacía

LÍNEAS 3 en adelante — DETALLE DE CAMBIOS (viñetas):
- Una viñeta por cada cambio relevante. Formato: "- :gitmoji: descripción detallada"
- Menciona explícitamente: nombres de funciones, clases, rutas de archivos, IDs, rutas de endpoints, nombres de botones o componentes que aparezcan en el patch.
- Explica qué hace o resuelve cada función/clase/componente modificado, no solo que fue modificado.
- Si hay varios fixes o features, sepáralos en viñetas distintas.
- Sé específico: en vez de "se modificó archivo X", di "se agregó la función Y en X que hace Z".
- Si no hay cambios reales: "- :white_check_mark: No se detectaron cambios de contenido relevantes"

LÍNEA FINAL — RESUMEN NO TÉCNICO:
Después de las viñetas, agrega una línea vacía y luego un bloque con este encabezado exacto:
"RESUMEN: <5 a 7 oraciones en lenguaje cotidiano explicando qué cambió y por qué importa, sin términos técnicos>"

Contexto:
- Rama: ${branch}
- Base de comparación: ${baseRef}

Archivos con cambios de contenido (diff-filter=ACDMRT):
${changedFiles || '(sin archivos en diff commit)'}

Estado del working tree:
${status || '(limpio)'}

Patch completo de diferencias:
${patch || '(sin patch disponible)'}
`;
}

async function requestDeepseek(prompt, apiKey) {
  const response = await axios.post(
    'https://api.deepseek.com/v1/chat/completions',
    {
      model: 'deepseek-chat',
      temperature: 0.2,
      max_tokens: 1500,
      messages: [
        {
          role: 'system',
          content:
            'Eres un experto en análisis de código y generador de changelogs técnicos detallados. Cumple el formato solicitado exactamente, respetando el orden: TÍTULO primero, luego viñetas detalladas, luego RESUMEN no técnico.',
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

  const rawLines = text.split('\n');
  const result = [];

  for (const rawLine of rawLines) {
    const line = rawLine.trim();

    // Empty lines: preserve as separators between sections
    if (!line) {
      // Only add blank line if result is not empty and last line wasn't already blank
      if (result.length > 0 && result[result.length - 1] !== '') {
        result.push('');
      }
      continue;
    }

    // TÍTULO: line — keep as-is (it's the commit title header)
    if (/^T[IÍ]TULO:/i.test(line)) {
      result.push(line);
      continue;
    }

    // RESUMEN: line — keep as-is (non-technical summary)
    if (/^RESUMEN:/i.test(line)) {
      result.push(line);
      continue;
    }

    // Bullet lines starting with - or *
    if (/^[-*]/.test(line)) {
      const clean = line.replace(/^[-*]\s*/, '').trim();
      result.push(clean.startsWith(':') ? `- ${clean}` : `- :wrench: ${clean}`);
      continue;
    }

    // Any other line: treat as plain text (e.g. continuation of RESUMEN)
    result.push(line);
  }

  // Remove trailing blank lines
  while (result.length && result[result.length - 1] === '') {
    result.pop();
  }

  return result.length
    ? result.join('\n')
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
