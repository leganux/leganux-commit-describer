#!/usr/bin/env node

require('dotenv').config();

const axios = require('axios');
const { execSync } = require('child_process');

function run(command) {
  return execSync(command, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

function runSafe(command) {
  try {
    return run(command);
  } catch (error) {
    return '';
  }
}

function getBaseRef() {
  const checkMain = runSafe('git show-ref --verify --quiet refs/remotes/origin/main; echo $?');
  if (checkMain.endsWith('0')) return 'origin/main';

  const checkMaster = runSafe('git show-ref --verify --quiet refs/remotes/origin/master; echo $?');
  if (checkMaster.endsWith('0')) return 'origin/master';

  const hasPreviousCommit = runSafe('git rev-parse --verify HEAD~1');
  if (hasPreviousCommit) return 'HEAD~1';

  return 'HEAD';
}

function getGitChanges(baseRef) {
  const branch = runSafe('git rev-parse --abbrev-ref HEAD') || 'unknown-branch';
  const changedFiles = runSafe(`git diff --name-status ${baseRef}...HEAD`);
  const patch = runSafe(`git diff --unified=1 ${baseRef}...HEAD`);
  const status = runSafe('git status --short');

  return {
    branch,
    baseRef,
    changedFiles,
    patch: patch.slice(0, 20000),
    status,
  };
}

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

async function main() {
  const isDryRun = process.argv.includes('--dry-run');
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey && !isDryRun) {
    console.error('Error: falta AI_API_KEY en el .env');
    process.exit(1);
  }

  const baseRef = getBaseRef();
  const changes = getGitChanges(baseRef);
  const prompt = buildPrompt(changes);

  if (isDryRun) {
    console.log('DRY RUN - Resumen local de cambios detectados');
    console.log(`Base: ${baseRef}`);
    console.log(changes.changedFiles || 'Sin cambios detectados en diff contra base');
    return;
  }

  try {
    const aiText = await requestDeepseek(prompt, apiKey);
    const output = normalizeOutput(aiText);
    console.log(output);
  } catch (error) {
    const detail = error?.response?.data || error.message;
    console.error('Error al generar descripción con IA:', detail);
    process.exit(1);
  }
}

main();
