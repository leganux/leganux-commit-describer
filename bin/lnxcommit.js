#!/usr/bin/env node

'use strict';

const { program } = require('commander');
const readline = require('readline');
const fs = require('fs');
const path = require('path');

const {
  readConfig,
  writeConfig,
  CONFIG_FILE,
  CONFIG_DIR,
  isGitRepo,
  describeChanges,
} = require('../lib/core');

const { version } = require('../package.json');

// ─── Helper: leer input oculto desde terminal ─────────────────────────────────
function askSecret(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    // Silencia la salida para ocultar lo que se escribe
    process.stdout.write(prompt);
    let input = '';

    // Desactivar echo en terminales que lo soporten
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.setEncoding('utf8');

      process.stdin.on('data', function handler(char) {
        if (char === '\n' || char === '\r' || char === '\u0004') {
          process.stdin.setRawMode(false);
          process.stdin.removeListener('data', handler);
          process.stdout.write('\n');
          rl.close();
          resolve(input);
        } else if (char === '\u0003') {
          // Ctrl+C
          process.stdout.write('\n');
          process.exit(0);
        } else if (char === '\u007f') {
          // Backspace
          input = input.slice(0, -1);
        } else {
          input += char;
        }
      });
    } else {
      // Sin TTY (p.ej. pipe): leer directamente
      rl.question('', (answer) => {
        rl.close();
        resolve(answer);
      });
    }
  });
}

program
  .name('lnxcommit')
  .description('CLI para describir cambios de commits con IA (DeepSeek)')
  .version(version);

// ─── configure ────────────────────────────────────────────────────────────────
program
  .command('configure')
  .description('Configura la API key de DeepSeek y la guarda en ~/.lnx_commit_describer/config.json')
  .action(async () => {
    console.log('🔧  Configuración de lnxcommit\n');

    const existing = readConfig();
    const maskedKey = existing.apiKey
      ? `${existing.apiKey.slice(0, 6)}${'*'.repeat(Math.max(0, existing.apiKey.length - 10))}${existing.apiKey.slice(-4)}`
      : '(no configurada)';

    console.log(`API key actual: ${maskedKey}\n`);

    const apiKey = await askSecret('Ingresa tu API key de DeepSeek: ');
    if (!apiKey || !apiKey.trim()) {
      console.error('❌  La API key no puede estar vacía.');
      process.exit(1);
    }

    const newConfig = { ...existing, apiKey: apiKey.trim() };
    writeConfig(newConfig);

    console.log(`\n✅  API key guardada en: ${CONFIG_FILE}`);
  });

// ─── describe ─────────────────────────────────────────────────────────────────
program
  .command('describe')
  .description('Analiza los cambios del repositorio git en el directorio actual y muestra la descripción en consola')
  .option('--path <ruta>', 'Ruta del repositorio git (por defecto: directorio actual)')
  .action(async (opts) => {
    // process.env.PWD is the shell's real working directory (avoids npm install dir resolution issues)
    const cwd = opts.path ? path.resolve(opts.path) : (process.env.PWD || process.cwd());

    console.log(`🔍  Analizando cambios en: ${cwd}\n`);

    try {
      const output = await describeChanges(cwd);
      console.log(output);
    } catch (err) {
      const detail = err?.response?.data || err.message;
      console.error('❌  Error:', detail);
      process.exit(1);
    }
  });

// ─── describeandexport ────────────────────────────────────────────────────────
program
  .command('describeandexport')
  .description('Analiza los cambios del repositorio git y exporta la descripción a un archivo .txt')
  .option('--path <ruta>', 'Ruta del repositorio git (por defecto: directorio actual)')
  .option('--output <archivo>', 'Nombre del archivo de salida (por defecto: commit-description.txt)')
  .action(async (opts) => {
    const cwd = opts.path ? path.resolve(opts.path) : (process.env.PWD || process.cwd());
    const outputFile = opts.output
      ? path.resolve(opts.output)
      : path.join(cwd, 'commit-description.txt');

    console.log(`🔍  Analizando cambios en: ${cwd}\n`);

    try {
      const output = await describeChanges(cwd);

      const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
      const fileContent = `# Descripción de cambios\nGenerado: ${timestamp}\nDirectorio: ${cwd}\n\n${output}\n`;

      fs.writeFileSync(outputFile, fileContent, 'utf8');

      console.log(output);
      console.log(`\n📄  Descripción exportada a: ${outputFile}`);
    } catch (err) {
      const detail = err?.response?.data || err.message;
      console.error('❌  Error:', detail);
      process.exit(1);
    }
  });

program.parse(process.argv);
