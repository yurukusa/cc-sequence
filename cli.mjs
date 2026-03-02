#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

const CONCURRENCY = 8;

async function getJsonlFiles(dir) {
  const files = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const tasks = [];
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) tasks.push(getJsonlFiles(full));
      else if (e.name.endsWith('.jsonl')) files.push(full);
    }
    const sub = await Promise.all(tasks);
    for (const s of sub) files.push(...s);
  } catch {}
  return files;
}

async function analyzeFile(filePath) {
  let text;
  try { text = await readFile(filePath, 'utf8'); } catch { return null; }
  const tools = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    try {
      const obj = JSON.parse(line);
      const content = (obj.message || obj).content;
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b.type === 'tool_use' && b.name) tools.push(b.name);
      }
    } catch {}
  }
  return tools.length >= 3 ? tools : null;
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes('--json');
  const afterArg = args.find(a => a.startsWith('--after='))?.slice(8);

  const projectsDir = join(homedir(), '.claude', 'projects');
  const allFiles = await getJsonlFiles(projectsDir);

  const trigrams = {};
  let totalTrigrams = 0;

  let idx = 0;
  async function worker() {
    while (idx < allFiles.length) {
      const file = allFiles[idx++];
      const tools = await analyzeFile(file);
      if (!tools) continue;
      for (let i = 0; i < tools.length - 2; i++) {
        const key = `${tools[i]}→${tools[i+1]}→${tools[i+2]}`;
        trigrams[key] = (trigrams[key] || 0) + 1;
        totalTrigrams++;
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // Sort all
  const sorted = Object.entries(trigrams).sort((a, b) => b[1] - a[1]);

  // --after=A→B: show what 3rd tool follows A→B
  if (afterArg) {
    const prefix = afterArg;
    const matches = sorted.filter(([k]) => k.startsWith(prefix + '→'));
    if (!matches.length) { console.error(`No data for: ${prefix}`); process.exit(1); }
    const total = matches.reduce((s, [, n]) => s + n, 0);
    console.log(`cc-sequence: After ${prefix} (${total.toLocaleString()} occurrences)`);
    console.log('='.repeat(50));
    for (const [k, n] of matches.slice(0, 15)) {
      const third = k.split('→')[2];
      console.log(`→${third.padEnd(15)} ${n.toLocaleString().padStart(6)}  (${(n/total*100).toFixed(1)}%)`);
    }
    return;
  }

  // Cross-tool trigrams (at least 2 distinct tools in the triple)
  const cross = sorted.filter(([k]) => {
    const parts = k.split('→');
    return new Set(parts).size >= 2;
  });

  // ABA patterns
  const aba = sorted.filter(([k]) => {
    const parts = k.split('→');
    return parts[0] === parts[2] && parts[0] !== parts[1];
  });

  if (jsonMode) {
    console.log(JSON.stringify({
      totalTrigrams,
      top20: Object.fromEntries(sorted.slice(0, 20).map(([k, n]) => [k, { count: n, pct: +(n/totalTrigrams*100).toFixed(2) }])),
      top10Cross: Object.fromEntries(cross.slice(0, 10).map(([k, n]) => [k, { count: n, pct: +(n/totalTrigrams*100).toFixed(2) }])),
      top10ABA: Object.fromEntries(aba.slice(0, 10).map(([k, n]) => [k, { count: n, pct: +(n/totalTrigrams*100).toFixed(2) }])),
    }, null, 2));
    return;
  }

  const bar = (n, max, w = 18) => '█'.repeat(Math.round(n/max*w)) + '░'.repeat(w - Math.round(n/max*w));
  const maxN = sorted[0]?.[1] || 1;
  const maxCross = cross[0]?.[1] || 1;
  const maxABA = aba[0]?.[1] || 1;

  console.log('cc-sequence — Tool Trigram Analyzer');
  console.log('=====================================');
  console.log(`Total trigrams: ${totalTrigrams.toLocaleString()}`);
  console.log();

  console.log('Top 15 Trigrams (all patterns)');
  console.log('-------------------------------');
  for (const [k, n] of sorted.slice(0, 15)) {
    const pct = (n/totalTrigrams*100).toFixed(2);
    console.log(`${k.padEnd(35)} ${bar(n, maxN)} ${n.toLocaleString().padStart(7)}  ${pct}%`);
  }
  console.log();

  console.log('Top 10 Cross-Tool Sequences (≥2 distinct tools)');
  console.log('------------------------------------------------');
  for (const [k, n] of cross.slice(0, 10)) {
    const pct = (n/totalTrigrams*100).toFixed(2);
    console.log(`${k.padEnd(35)} ${bar(n, maxCross)} ${n.toLocaleString().padStart(7)}  ${pct}%`);
  }
  console.log();

  console.log('Top 10 ABA Patterns (X→Y→X — ping-pong loops)');
  console.log('-----------------------------------------------');
  for (const [k, n] of aba.slice(0, 10)) {
    const pct = (n/totalTrigrams*100).toFixed(2);
    console.log(`${k.padEnd(35)} ${bar(n, maxABA)} ${n.toLocaleString().padStart(7)}  ${pct}%`);
  }
  console.log();
  console.log('→ npx cc-sequence --after=Edit→Bash   # what follows Edit→Bash?');
  console.log('→ npx cc-sequence --json              # raw data');
}

main().catch(e => { console.error(e.message); process.exit(1); });
