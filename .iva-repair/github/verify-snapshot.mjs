import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const repo = '/root/iva/data/iva-config-repo';
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 30 * 1024 * 1024 });
const paths = git('diff', '--cached', '--name-only', '--diff-filter=ACM', '-z').toString().split('\0').filter(Boolean);
const env = readFileSync('/root/iva/current/.env', 'utf8');
const secrets = env.split(/\r?\n/).flatMap((line) => {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
  if (!match || !/(?:KEY|TOKEN|SECRET|PASSWORD|BEARER|SESSION|HASH|POSTGRES_URL|DATABASE_URL)/i.test(match[1])) return [];
  let value = match[2].trim();
  if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
  return value.length >= 8 ? [value] : [];
});
const problems = [];
for (const path of paths) {
  if (/(?:^|\/)(?:vault|data|logs|\.env|\.eve|node_modules)(?:\/|$)|\.bak(?:\.|$)|HANDOFF/i.test(path)) {
    problems.push(`${path}: excluded path`);
    continue;
  }
  const text = git('show', `:${path}`).toString('utf8');
  if (secrets.some((value) => text.includes(value))) problems.push(`${path}: matches live credential`);
  // This exact source was inspected: PREFIXED_KEYS contains invented detection fixtures.
  const reviewedFixture = path === 'custom/agent/lib/security-gate.test.ts' &&
    createHash('sha256').update(text).digest('hex') === '5b18094f83900f400a27bd7fbe500cfe69ba7239e12b0819398215e240b156fd';
  if (!reviewedFixture && /-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----|\bsk-(?:kimi-)?[A-Za-z0-9_-]{24,}|\bAIza[A-Za-z0-9_-]{30,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\b\d{8,12}:[A-Za-z0-9_-]{30,}/.test(text)) {
    problems.push(`${path}: credential-shaped value`);
    if (path.endsWith('.test.ts')) {
      for (const [index, line] of text.split('\n').entries()) {
        const pattern = /\bsk-(?:kimi-)?[A-Za-z0-9_-]{24,}|\bAIza[A-Za-z0-9_-]{30,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\b\d{8,12}:[A-Za-z0-9_-]{30,}/g;
        if (pattern.test(line)) console.error(`${path}:${index + 1}: ${line.replace(pattern, '<credential-shaped test value>')}`);
      }
    }
  }
  if (path.startsWith('config/systemd/') && /(?:API_KEY|BOT_TOKEN|API_HASH|PASSWORD|SECRET|BEARER)\s*=\s*["']?[^\s"'$<>]+/i.test(text)) {
    problems.push(`${path}: inline sensitive systemd setting`);
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`PASS: ${paths.length} staged files checked; no live credentials or excluded artifacts detected`);
}
