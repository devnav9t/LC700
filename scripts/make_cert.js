// Creates certs/cert.pem + certs/key.pem for `--https`, valid for localhost and this machine's LAN addresses.
// Usage: node scripts/make_cert.js [extra-hostname-or-ip ...]
//
// Prefers `mkcert` (https://github.com/FiloSottile/mkcert): it makes a local CA, so after installing that CA on
// your phone the certificate is trusted with no warnings. Falls back to a plain self-signed certificate via
// `openssl`, which browsers will warn about and which iOS will not trust for installing the app.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = path.join(__dirname, '..', 'certs');
const CERT = path.join(DIR, 'cert.pem'), KEY = path.join(DIR, 'key.pem');

const names = new Set(['localhost', '127.0.0.1', '::1', os.hostname(), ...process.argv.slice(2)]);
for (const list of Object.values(os.networkInterfaces())) {
  for (const i of list || []) if (i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')) names.add(i.address);
}
const hosts = [...names].filter(Boolean);

// With shell:true (Windows) a missing command doesn't set .error, cmd.exe just exits non-zero, so check both.
const has = cmd => { const r = spawnSync(cmd, ['--version'], { stdio: 'ignore', shell: process.platform === 'win32' }); return !r.error && r.status === 0; };
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false });
  if (r.error || r.status !== 0) { console.error(`${cmd} failed${r.error ? ': ' + r.error.message : ''}`); process.exit(1); }
};

fs.mkdirSync(DIR, { recursive: true });
if (has('mkcert')) {
  console.log('Using mkcert for:', hosts.join(', '));
  run('mkcert', ['-install']);
  run('mkcert', ['-cert-file', CERT, '-key-file', KEY, ...hosts]);
  const caRoot = spawnSync('mkcert', ['-CAROOT'], { encoding: 'utf8' }).stdout.trim();
  console.log(`\nDone. To trust it on a phone, copy ${path.join(caRoot, 'rootCA.pem')} to the phone and install it`);
  console.log('(see "HTTPS" in the README). The root CA key stays on this computer - never share rootCA-key.pem.');
} else if (has('openssl')) {
  console.log('mkcert not found; creating a self-signed certificate with openssl for:', hosts.join(', '));
  const san = hosts.map(h => (/^[\d.]+$/.test(h) || h.includes(':') ? 'IP:' : 'DNS:') + h).join(',');
  run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '825', '-keyout', KEY, '-out', CERT,
    '-subj', '/CN=LC750 Tracker', '-addext', `subjectAltName=${san}`]);
  console.log('\nDone. Browsers will show a warning for a self-signed certificate. For a trusted setup, install mkcert and re-run.');
} else {
  console.error('Neither mkcert nor openssl was found. Install mkcert (recommended): https://github.com/FiloSottile/mkcert');
  process.exit(1);
}
console.log(`\nWrote ${path.relative(process.cwd(), CERT)} and ${path.relative(process.cwd(), KEY)}. Start with:  npm run lan:https`);
