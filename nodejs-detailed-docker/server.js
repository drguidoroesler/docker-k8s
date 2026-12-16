'use strict';

// Diagnostic "echo" server: shows everything about the incoming request
// and the environment (host / container / Kubernetes) it is running in.
// No external dependencies – only Node.js built-ins.

const http = require('http');
const os = require('os');
const fs = require('fs');
const dns = require('dns');
const { URL } = require('url');

const port = process.env.PORT || 3000;
const startedAt = new Date();
let requestCount = 0;

// Environment variables whose names match this are masked unless REVEAL_SECRETS=true
const SECRET_PATTERN = /(SECRET|PASSWORD|PASSWD|TOKEN|API_?KEY|PRIVATE|CREDENTIAL|AUTH)/i;
const REVEAL_SECRETS = process.env.REVEAL_SECRETS === 'true';

// ---------- helpers ----------

function readFileSafe(path, maxBytes = 64 * 1024) {
  try {
    const buf = fs.readFileSync(path);
    return buf.slice(0, maxBytes).toString('utf8').trim();
  } catch (e) {
    return null;
  }
}

function exists(path) {
  try { fs.accessSync(path); return true; } catch (e) { return false; }
}

function formatBytes(n) {
  if (n === null || n === undefined || isNaN(n)) return n;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return n.toFixed(1) + ' ' + units[i];
}

function formatDuration(sec) {
  sec = Math.floor(sec);
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600),
        m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return `${d}d ${h}h ${m}m ${s}s`;
}

function maskedEnv() {
  const out = {};
  for (const key of Object.keys(process.env).sort()) {
    out[key] = (!REVEAL_SECRETS && SECRET_PATTERN.test(key)) ? '***masked***' : process.env[key];
  }
  return out;
}

// ---------- request details ----------

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
    });
    req.on('end', () => resolve({ size, text: Buffer.concat(chunks).toString('utf8'), truncated: size > limit }));
    req.on('error', () => resolve({ size, text: '', truncated: false }));
  });
}

function requestInfo(req, body) {
  const sock = req.socket;
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const query = {};
  for (const [k, v] of url.searchParams) {
    if (k in query) query[k] = [].concat(query[k], v); else query[k] = v;
  }

  // Pair up raw headers to keep original casing and order (incl. duplicates)
  const rawHeaders = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    rawHeaders.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
  }

  const xff = req.headers['x-forwarded-for'];
  return {
    receivedAt: new Date().toISOString(),
    requestNumber: requestCount,
    method: req.method,
    url: req.url,
    path: url.pathname,
    query,
    httpVersion: req.httpVersion,
    client: {
      remoteAddress: sock.remoteAddress,
      remotePort: sock.remotePort,
      remoteFamily: sock.remoteFamily,
      // Real client IP when behind proxies / load balancers / ingress:
      xForwardedFor: xff || null,
      forwardedChain: xff ? xff.split(',').map((s) => s.trim()) : [],
      xRealIp: req.headers['x-real-ip'] || null,
      forwarded: req.headers['forwarded'] || null,
      xForwardedProto: req.headers['x-forwarded-proto'] || null,
      xForwardedHost: req.headers['x-forwarded-host'] || null,
      likelyOriginalClientIp: (xff ? xff.split(',')[0].trim() : null) || req.headers['x-real-ip'] || sock.remoteAddress,
    },
    server: {
      localAddress: sock.localAddress,
      localPort: sock.localPort,
    },
    tls: !!sock.encrypted,
    headers: req.headers,
    rawHeaders,
    cookies: parseCookies(req.headers.cookie),
    body: {
      bytes: body.size,
      truncated: body.truncated,
      contentType: req.headers['content-type'] || null,
      text: body.text || null,
    },
  };
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

// ---------- environment details ----------

function networkInterfaces() {
  const out = {};
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    out[name] = addrs.map((a) => ({ address: a.address, family: a.family, netmask: a.netmask, cidr: a.cidr, mac: a.mac, internal: a.internal }));
  }
  return out;
}

function cgroupLimits() {
  // cgroup v2
  const v2 = {
    memoryMax: readFileSafe('/sys/fs/cgroup/memory.max'),
    memoryCurrent: readFileSafe('/sys/fs/cgroup/memory.current'),
    cpuMax: readFileSafe('/sys/fs/cgroup/cpu.max'),
    pidsMax: readFileSafe('/sys/fs/cgroup/pids.max'),
  };
  // cgroup v1
  const v1 = {
    memoryLimit: readFileSafe('/sys/fs/cgroup/memory/memory.limit_in_bytes'),
    memoryUsage: readFileSafe('/sys/fs/cgroup/memory/memory.usage_in_bytes'),
    cpuQuota: readFileSafe('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'),
    cpuPeriod: readFileSafe('/sys/fs/cgroup/cpu/cpu.cfs_period_us'),
  };
  const version = v2.memoryMax !== null || v2.cpuMax !== null ? 'v2' : (v1.memoryLimit !== null ? 'v1' : 'unknown');
  const res = { version };
  if (version === 'v2') {
    res.raw = v2;
    if (v2.memoryMax && v2.memoryMax !== 'max') res.memoryLimit = formatBytes(Number(v2.memoryMax));
    else res.memoryLimit = 'unlimited';
    if (v2.memoryCurrent) res.memoryUsage = formatBytes(Number(v2.memoryCurrent));
    if (v2.cpuMax) {
      const [q, p] = v2.cpuMax.split(' ');
      res.cpuLimit = q === 'max' ? 'unlimited' : (Number(q) / Number(p)).toFixed(2) + ' CPUs';
    }
  } else if (version === 'v1') {
    res.raw = v1;
    const lim = Number(v1.memoryLimit);
    res.memoryLimit = lim > 2 ** 60 ? 'unlimited' : formatBytes(lim);
    if (v1.memoryUsage) res.memoryUsage = formatBytes(Number(v1.memoryUsage));
    const q = Number(v1.cpuQuota), p = Number(v1.cpuPeriod);
    res.cpuLimit = q > 0 && p > 0 ? (q / p).toFixed(2) + ' CPUs' : 'unlimited';
  }
  return res;
}

function containerInfo() {
  const cgroup = readFileSafe('/proc/1/cgroup') || readFileSafe('/proc/self/cgroup');
  const mountinfo = readFileSafe('/proc/self/mountinfo', 256 * 1024) || '';
  let containerId = null;
  const m = (cgroup || '').match(/[0-9a-f]{64}/) || mountinfo.match(/\/containers\/([0-9a-f]{64})/) || mountinfo.match(/[0-9a-f]{64}/);
  if (m) containerId = m[1] || m[0];

  let runtime = 'none detected';
  if (exists('/.dockerenv')) runtime = 'docker';
  else if (exists('/run/.containerenv')) runtime = 'podman';
  else if (/kubepods/.test(cgroup || '')) runtime = 'kubernetes (containerd/cri-o)';
  else if (/docker|containerd|crio|libpod/.test(cgroup || '') || containerId) runtime = 'container (generic)';

  return {
    runtime,
    containerId,
    containerIdShort: containerId ? containerId.slice(0, 12) : null,
    podmanContainerEnv: readFileSafe('/run/.containerenv'),
    cgroup,
    limits: cgroupLimits(),
  };
}

function kubernetesInfo() {
  const sa = '/var/run/secrets/kubernetes.io/serviceaccount';
  const inK8s = !!process.env.KUBERNETES_SERVICE_HOST || exists(sa);
  if (!inK8s) return { detected: false };
  return {
    detected: true,
    apiServer: process.env.KUBERNETES_SERVICE_HOST ? `${process.env.KUBERNETES_SERVICE_HOST}:${process.env.KUBERNETES_SERVICE_PORT}` : null,
    namespace: readFileSafe(`${sa}/namespace`),
    serviceAccountTokenMounted: exists(`${sa}/token`),
    // Populated if you expose them via the Downward API (see Dockerfile/README notes)
    podName: process.env.POD_NAME || process.env.HOSTNAME || null,
    podNamespace: process.env.POD_NAMESPACE || null,
    podIp: process.env.POD_IP || null,
    nodeName: process.env.NODE_NAME || null,
    serviceAccount: process.env.POD_SERVICE_ACCOUNT || null,
    podLabels: readFileSafe('/etc/podinfo/labels'),
    podAnnotations: readFileSafe('/etc/podinfo/annotations'),
  };
}

function osRelease() {
  const txt = readFileSafe('/etc/os-release');
  if (!txt) return null;
  const out = {};
  for (const line of txt.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).replace(/^"|"$/g, '');
  }
  return out;
}

function mounts() {
  const txt = readFileSafe('/proc/self/mounts', 256 * 1024);
  if (!txt) return null;
  return txt.split('\n')
    .map((l) => l.split(' '))
    .filter((p) => p.length >= 4 && !/^(proc|sysfs|cgroup2?|devpts|mqueue|tmpfs)$/.test(p[2]) || (p[2] === 'tmpfs' && !/^\/(dev|proc|sys)/.test(p[1])))
    .map((p) => ({ device: p[0], mountPoint: p[1], type: p[2], options: p[3] }));
}

function environmentInfo() {
  const mem = process.memoryUsage();
  let user = null;
  try { user = os.userInfo(); } catch (e) { user = { uid: process.getuid && process.getuid(), error: e.message }; }

  return {
    hostname: os.hostname(),
    container: containerInfo(),
    kubernetes: kubernetesInfo(),
    os: {
      platform: os.platform(),
      type: os.type(),
      release: os.release(),
      version: os.version ? os.version() : null,
      arch: os.arch(),
      distro: osRelease(),
      uptime: formatDuration(os.uptime()),
      loadAvg: os.loadavg(),
      totalMemory: formatBytes(os.totalmem()),
      freeMemory: formatBytes(os.freemem()),
      cpuCount: os.cpus().length,
      cpuModel: (os.cpus()[0] || {}).model || null,
      availableParallelism: os.availableParallelism ? os.availableParallelism() : null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      serverTime: new Date().toISOString(),
    },
    process: {
      pid: process.pid,
      ppid: process.ppid,
      user: { uid: user.uid, gid: user.gid, username: user.username, homedir: user.homedir, shell: user.shell },
      cwd: process.cwd(),
      execPath: process.execPath,
      argv: process.argv,
      nodeVersion: process.version,
      versions: process.versions,
      startedAt: startedAt.toISOString(),
      uptime: formatDuration(process.uptime()),
      requestsServed: requestCount,
      memory: {
        rss: formatBytes(mem.rss),
        heapTotal: formatBytes(mem.heapTotal),
        heapUsed: formatBytes(mem.heapUsed),
        external: formatBytes(mem.external),
      },
    },
    network: {
      interfaces: networkInterfaces(),
      dnsServers: dns.getServers(),
      resolvConf: readFileSafe('/etc/resolv.conf'),
      hostsFile: readFileSafe('/etc/hosts'),
    },
    mounts: mounts(),
    environmentVariables: maskedEnv(),
    secretsMasked: !REVEAL_SECRETS,
  };
}

// ---------- rendering ----------

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderValue(v) {
  if (v === null || v === undefined) return '<span class="null">–</span>';
  if (Array.isArray(v)) {
    if (v.length === 0) return '<span class="null">[]</span>';
    if (v.every((x) => typeof x !== 'object' || x === null)) return escapeHtml(v.join(', '));
    return v.map(renderValue).join('');
  }
  if (typeof v === 'object') return renderTable(v);
  const s = String(v);
  return s.includes('\n') ? `<pre>${escapeHtml(s)}</pre>` : escapeHtml(s);
}

function renderTable(obj) {
  const rows = Object.entries(obj)
    .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${renderValue(v)}</td></tr>`)
    .join('');
  return `<table>${rows}</table>`;
}

function renderHtml(data) {
  const section = (title, obj, open = true) =>
    `<details ${open ? 'open' : ''}><summary>${escapeHtml(title)}</summary>${renderTable(obj)}</details>`;
  const r = data.request, e = data.environment;
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(e.hostname)} – request inspector</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font: 14px/1.45 system-ui, sans-serif; margin: 2rem auto; max-width: 1100px; padding: 0 1rem; color: #1d1d1f; background: #fafafa; }
  h1 { font-size: 1.4rem; margin-bottom: .2rem; } .sub { color: #666; margin-bottom: 1.5rem; }
  details { background: #fff; border: 1px solid #e3e3e3; border-radius: 8px; margin: .8rem 0; padding: .4rem .9rem; }
  summary { font-weight: 600; cursor: pointer; padding: .3rem 0; }
  table { border-collapse: collapse; width: 100%; margin: .3rem 0; }
  th, td { text-align: left; vertical-align: top; padding: .25rem .5rem; border-top: 1px solid #f0f0f0; word-break: break-word; }
  th { width: 230px; font-weight: 500; color: #555; font-family: ui-monospace, monospace; font-size: 12.5px; }
  td { font-family: ui-monospace, monospace; font-size: 12.5px; }
  td table th { width: 180px; } pre { margin: 0; white-space: pre-wrap; }
  .null { color: #aaa; } code { background: #eee; padding: 0 .3rem; border-radius: 4px; }
  @media (prefers-color-scheme: dark) { body { background: #1b1b1d; color: #e6e6e6; } details { background: #242427; border-color: #333; }
    th { color: #aaa; } th, td { border-color: #2f2f33; } code { background: #333; } }
</style></head><body>
<h1>[${escapeHtml(e.hostname)}] Serving requests from myapp</h1>
<div class="sub">${escapeHtml(r.method)} <code>${escapeHtml(r.url)}</code> from <b>${escapeHtml(r.client.likelyOriginalClientIp)}</b>
 · runtime: <b>${escapeHtml(e.container.runtime)}</b> · request #${r.requestNumber}
 · also available as <code>?format=json</code> or <code>?format=text</code></div>
${section('Request', { method: r.method, url: r.url, path: r.path, httpVersion: r.httpVersion, tls: r.tls, receivedAt: r.receivedAt, query: r.query })}
${section('Client / connection', { ...r.client, ...r.server })}
${section('Request headers', r.headers)}
${section('Raw headers (original order & casing)', Object.fromEntries(r.rawHeaders.map((h, i) => [String(i + 1), h])), false)}
${Object.keys(r.cookies).length ? section('Cookies', r.cookies) : ''}
${r.body.bytes ? section('Request body', r.body) : ''}
${section('Container', e.container)}
${section('Kubernetes', e.kubernetes)}
${section('Operating system', e.os)}
${section('Process / Node.js', e.process, false)}
${section('Network', e.network)}
${e.mounts ? section('Mounts', Object.fromEntries(e.mounts.map((m) => [m.mountPoint, `${m.type}  ${m.device}  (${m.options})`])), false) : ''}
${section('Environment variables' + (e.secretsMasked ? ' (secret-looking values masked; set REVEAL_SECRETS=true to show)' : ''), e.environmentVariables)}
</body></html>`;
}

function renderText(data) {
  const lines = [];
  const walk = (obj, indent) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) { lines.push(`${indent}${k}:`); walk(v, indent + '  '); }
      else if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) { lines.push(`${indent}${k}:`); v.forEach((x, i) => { lines.push(`${indent}  [${i}]`); walk(x, indent + '    '); }); }
      else lines.push(`${indent}${k}: ${Array.isArray(v) ? v.join(', ') : (typeof v === 'string' && v.includes('\n') ? '\n' + v.split('\n').map((l) => indent + '    ' + l).join('\n') : v)}`);
    }
  };
  walk(data, '');
  return lines.join('\n') + '\n';
}

// ---------- server ----------

async function handleRequest(req, res) {
  requestCount++;
  const body = await readBody(req);

  // Cheap endpoint for liveness/readiness probes
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok\n');
  }

  const data = { request: requestInfo(req, body), environment: environmentInfo() };

  const url = new URL(req.url, 'http://x');
  let format = url.searchParams.get('format');
  if (!format) {
    const accept = req.headers.accept || '';
    const ua = req.headers['user-agent'] || '';
    if (accept.includes('text/html')) format = 'html';
    else if (accept.includes('application/json')) format = 'json';
    else if (/curl|wget|httpie/i.test(ua)) format = 'text';
    else format = 'json';
  }

  console.log(`${data.request.receivedAt} ${data.request.client.likelyOriginalClientIp} ${req.method} ${req.url} -> ${format}`);

  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Served-By', os.hostname());
  if (format === 'html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(renderHtml(data));
  } else if (format === 'text') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(renderText(data));
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data, null, 2) + '\n');
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal error: ' + err.message + '\n');
  });
});

server.listen(port, '0.0.0.0', () => {
  console.log(`[${os.hostname()}] Server listening on port ${port}`);
});

// Graceful shutdown so `docker stop` / pod termination is fast and clean
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`Received ${sig}, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
