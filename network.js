import { networkInterfaces } from 'node:os';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';

export function pickAddress(
  interfaces = networkInterfaces(),
  mode = process.env.KUFAR_INTERFACE || 'auto',
) {
  if (mode === 'default') return undefined;
  for (const [name, ips] of Object.entries(interfaces)) {
    if (
      mode === 'auto'
        ? /tun|tap|vpn|virtual|hyper-v|vethernet|wsl|docker|tailscale|wireguard|zerotier|loopback/i.test(
            name,
          )
        : mode !== name
    )
      continue;
    const ip = ips.find((a) => !a.internal && a.family === 'IPv4' && !a.address.startsWith('169.254.'));
    if (ip) return ip.address;
  }
  if (mode !== 'auto') throw Error('Нет интерфейса ' + mode);
}
export const isKufar = (host) => /^(?:[a-z0-9-]+\.)*kufar\.by$/i.test(host);

// Only the specific TLS hosts required by the login page, not all Google domains.
const loginHosts = new Set([
  'www.google.com',
  'www.gstatic.com',
  'www.recaptcha.net',
  'recaptcha.google.com',
  'fonts.gstatic.com',
  'fonts.googleapis.com',
  'accounts.google.com',
  'accounts.gstatic.com',
  'ssl.gstatic.com',
  'apis.google.com',
]);
export const allowedHost = (host) => isKufar(host) || loginHosts.has(host.toLowerCase());

export function getJSON(path) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      {
        hostname: 'api.kufar.by',
        path,
        localAddress: pickAddress(),
        family: 4,
        signal: AbortSignal.timeout(18000),
        headers: { Accept: 'application/json' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(Error(`Куфар HTTP ${res.statusCode}`));
          return;
        }
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (part) => {
          text += part;
          if (text.length > 5000000) req.destroy(Error('Слишком большой ответ'));
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(Error('Куфар вернул не JSON'));
          }
        });
      },
    );
    req.on('error', reject);
  });
}

// Chrome не позволяет задать localAddress. CONNECT только на loopback, без расшифровки TLS.
export async function route() {
  const localAddress = pickAddress();
  const server = http.createServer((_, res) => res.writeHead(403).end());
  const sockets = new Set();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => s.destroy());
  });
  server.on('connect', (req, client, head) => {
    const [host, port, ...extra] = req.url.split(':');
    if (!allowedHost(host) || port !== '443' || extra.length)
      return client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    const dest = net.connect({ host, port: 443, localAddress, family: 4 }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) dest.write(head);
      dest.pipe(client);
      client.pipe(dest);
    });
    dest.setTimeout(90000, () => dest.destroy());
    dest.on('error', () => dest.destroy());
    dest.on('close', () => client.destroy());
    client.on('close', () => dest.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    close() {
      for (const s of sockets) s.destroy();
      return new Promise((done) => server.close(done));
    },
  };
}
