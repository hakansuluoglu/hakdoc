// Turns the result files of a conformance run (test-results/conformance/*.json) into the generated
// tables of design/compat/conformance-report.md, between the GEN markers. The prose around the
// tables is written by hand and is left alone.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const resultsDir = path.join(root, 'test-results/conformance');
const reportFile = path.join(root, 'design/compat/conformance-report.md');
const ORDER = ['dataview', 'templater', 'tasks', 'kanban', 'calendar', 'style-settings', 'copilot', 'voice', 'minimal', 'combined'];
const TITLES = {
  dataview: 'Dataview',
  templater: 'Templater',
  tasks: 'Tasks',
  kanban: 'Kanban',
  calendar: 'Calendar',
  'style-settings': 'Style Settings',
  copilot: 'Copilot',
  voice: 'Voice',
  minimal: 'Minimal (theme) with Style Settings',
  combined: 'All eight plugins and Minimal together',
};
const PROJECTS = ['desktop', 'phone'];
const MARK = { pass: 'pass', fail: '**FAIL**', blocked: 'not run' };

function load() {
  const results = new Map();
  if (!fs.existsSync(resultsDir)) return results;
  for (const name of fs.readdirSync(resultsDir)) {
    if (!name.endsWith('.json')) continue;
    const result = JSON.parse(fs.readFileSync(path.join(resultsDir, name), 'utf8'));
    if (!ORDER.includes(result.scenario)) continue;
    if (!results.has(result.scenario)) results.set(result.scenario, {});
    results.get(result.scenario)[result.project] = result;
  }
  return results;
}

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

function scenarioSection(key, byProject) {
  const lines = [];
  const any = byProject.desktop ?? byProject.phone;
  const versions = any.plugins.map((plugin) => `${plugin.id} ${plugin.version}`).join(', ');
  lines.push(`### ${TITLES[key]}`, '');
  lines.push(`Installed: ${versions || 'no plugin'}${any.theme ? `; theme ${any.theme}` : ''}.`, '');
  // Checks in the order the scenario runs them; a check that exists on one profile only keeps its place.
  const names = [];
  for (const project of PROJECTS) for (const check of byProject[project]?.checks ?? []) if (!names.includes(check.name)) names.push(check.name);
  lines.push('| What a user does or sees | Desktop | Phone | First error, or why it was not run |', '|---|---|---|---|');
  for (const name of names) {
    const cells = PROJECTS.map((project) => {
      const check = byProject[project]?.checks.find((entry) => entry.name === name);
      return check ? MARK[check.status] : '–';
    });
    const details = [];
    for (const project of PROJECTS) {
      const check = byProject[project]?.checks.find((entry) => entry.name === name);
      if (check?.detail && !details.includes(check.detail)) details.push(check.status === 'fail' ? `${project}: ${check.detail}` : check.detail);
    }
    lines.push(`| ${cell(name)} | ${cells[0]} | ${cells[1]} | ${cell(details.join(' / '))} |`);
  }
  lines.push('');
  const notes = [];
  for (const project of PROJECTS) {
    const result = byProject[project];
    if (!result) {
      notes.push(`- ${project}: no result file (the scenario did not run or was skipped).`);
      continue;
    }
    for (const text of result.allowedConsoleErrors) notes.push(`- ${project}, expected console error: \`${cell(text).slice(0, 200)}\``);
    for (const text of result.notices) notes.push(`- ${project}, notice shown: "${cell(text).slice(0, 160)}"`);
  }
  if (notes.length) lines.push(...Array.from(new Set(notes)), '');
  return lines;
}

function outsideSection(results) {
  const rows = new Map();
  for (const key of ORDER) {
    for (const project of PROJECTS) {
      for (const request of results.get(key)?.[project]?.outside ?? []) {
        const id = `${request.host}|${request.via}|${request.method}|${request.path}`;
        if (!rows.has(id)) rows.set(id, { ...request, scenarios: new Set() });
        rows.get(id).scenarios.add(key);
      }
    }
  }
  const lines = ['| Host | How | Request | Seen in |', '|---|---|---|---|'];
  const sorted = Array.from(rows.values()).sort((a, b) => a.host.localeCompare(b.host) || a.path.localeCompare(b.path));
  for (const row of sorted) {
    const how = row.via === 'proxy' ? '`requestUrl` (server proxy), answered 404 by the harness' : row.via === 'websocket' ? 'WebSocket, closed by the harness' : 'request by the page, refused by the harness';
    const all = row.scenarios.size >= ORDER.length;
    lines.push(`| \`${row.host}\` | ${how} | \`${row.method} ${cell(row.path)}\` | ${all ? 'every scenario' : Array.from(row.scenarios).join(', ')} |`);
  }
  if (!sorted.length) lines.push('| – | – | – | – |');
  return lines;
}

function generate(results) {
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    // Not a checkout; the report still names the date.
  }
  const lines = [];
  let passed = 0;
  let failed = 0;
  let notRun = 0;
  for (const byProject of results.values()) {
    for (const result of Object.values(byProject)) {
      for (const check of result.checks) {
        if (check.status === 'pass') passed += 1;
        else if (check.status === 'fail') failed += 1;
        else notRun += 1;
      }
    }
  }
  lines.push(`Generated by \`tools/conformance/report.mjs\` on ${new Date().toISOString().slice(0, 10)} from the run at commit \`${commit}\`: ${passed} checks passed, ${failed} failed, ${notRun} were not run (reason in the last column).`, '');
  lines.push('"not run" is never a pass: it marks a check that needs something outside this unit, with the reason. The last four rows of every table are the same for each scenario: the harness collects load errors, page errors, console errors and failed requests for the whole run.', '');
  for (const key of ORDER) {
    if (results.has(key)) lines.push(...scenarioSection(key, results.get(key)));
    else lines.push(`### ${TITLES[key]}`, '', 'No result: the scenario did not run (missing release files, or it was not part of the run).', '');
  }
  return { results: lines.join('\n').trimEnd(), outside: outsideSection(results).join('\n') };
}

function replaceBlock(text, name, body) {
  const open = `<!--GEN:${name}-->`;
  const close = `<!--/GEN:${name}-->`;
  const start = text.indexOf(open);
  const end = text.indexOf(close);
  if (start === -1 || end === -1) return null;
  return `${text.slice(0, start + open.length)}\n${body}\n${text.slice(end)}`;
}

const results = load();
if (results.size === 0) {
  console.log('[conformance] no result files under test-results/conformance; the report was left as it is');
  process.exit(0);
}
const generated = generate(results);
if (!fs.existsSync(reportFile)) {
  console.log(generated.results);
  console.log(generated.outside);
  process.exit(0);
}
let text = fs.readFileSync(reportFile, 'utf8');
for (const [name, body] of Object.entries(generated)) {
  const next = replaceBlock(text, name, body);
  if (next === null) {
    console.error(`[conformance] ${path.relative(root, reportFile)} has no GEN:${name} block`);
    process.exit(1);
  }
  text = next;
}
fs.writeFileSync(reportFile, text);
console.log(`[conformance] ${path.relative(root, reportFile)} updated${process.argv.includes('--partial') ? ' (partial run: other scenarios keep their earlier results)' : ''}`);
