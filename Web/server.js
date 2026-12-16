import { createServer as createHttpServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const HOST = '127.0.0.1';
const DEFAULT_PORT = 4173;
const PUBLIC_DEMO_ONLY = process.env.PUBLIC_DEMO_ONLY === 'true';
const API_ORIGIN = PUBLIC_DEMO_ONLY ? '' : new URL(process.env.API_BASE_URL || 'http://127.0.0.1:8000').origin;
const INFERENCE_ORIGIN = process.env.PUBLIC_INFERENCE_API_URL ? new URL(process.env.PUBLIC_INFERENCE_API_URL).origin : '';

const PUBLIC_FILES = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['styles.css', 'text/css; charset=utf-8'],
  ['brand-refresh.css', 'text/css; charset=utf-8'],
  ['brand.js', 'text/javascript; charset=utf-8'],
  ['institutional.css', 'text/css; charset=utf-8'],
  ['capture-guide.css', 'text/css; charset=utf-8'],
  ['capture-guide.js', 'text/javascript; charset=utf-8'],
  ['accounts.js', 'text/javascript; charset=utf-8'],
  ['monitor-charts.css', 'text/css; charset=utf-8'],
  ['monitor-charts.js', 'text/javascript; charset=utf-8'],
  ['monitoring.js', 'text/javascript; charset=utf-8'],
  ['monitoring.css', 'text/css; charset=utf-8'],
  ['history.js', 'text/javascript; charset=utf-8'],
  ['product.js', 'text/javascript; charset=utf-8'],
  ['product.css', 'text/css; charset=utf-8'],
  ['capture-review.js', 'text/javascript; charset=utf-8'],
  ['capture-review.css', 'text/css; charset=utf-8'],
  ['mobile-capture.css', 'text/css; charset=utf-8'],
  ['mobile-capture.js', 'text/javascript; charset=utf-8'],
  ['recorded-webm.js', 'text/javascript; charset=utf-8'],
  ['pwa.js', 'text/javascript; charset=utf-8'],
  ['sw.js', 'text/javascript; charset=utf-8'],
  ['app.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['offline.html', 'text/html; charset=utf-8'],
  ['offline.css', 'text/css; charset=utf-8'],
  ['app.js', 'text/javascript; charset=utf-8'],
  ['api.js', 'text/javascript; charset=utf-8'],
  ['config.js', 'text/javascript; charset=utf-8']
]);

// Assets are enumerated once at startup; only explicit files in public/assets are served.
const ASSET_TYPES = { '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
for (const asset of await readdir(path.join(PUBLIC_DIR, 'assets'), { withFileTypes: true })) {
  const type = ASSET_TYPES[path.extname(asset.name)];
  if (asset.isFile() && type) PUBLIC_FILES.set(`assets/${asset.name}`, type);
}

function decodeRequestPath(rawTarget) {
  const rawPath = (rawTarget || '/').split('?')[0];
  try {
    return decodeURIComponent(rawPath);
  } catch {
    return null;
  }
}

function isSafeRelativePath(decodedPath) {
  if (!decodedPath || !decodedPath.startsWith('/') || decodedPath.includes('\0')) {
    return false;
  }

  // Reject traversal before any filesystem operation, including encoded slash/backslash variants.
  if (decodedPath.includes('\\') || decodedPath.split('/').some((segment) => segment === '..')) {
    return false;
  }

  return true;
}

function resolvePublicPath(rawTarget) {
  const decodedPath = decodeRequestPath(rawTarget);
  if (!isSafeRelativePath(decodedPath)) {
    return { status: 400, filePath: null, contentType: 'text/plain; charset=utf-8' };
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.slice(1);
  const contentType = PUBLIC_FILES.get(relativePath);
  if (!contentType) {
    return { status: 404, filePath: null, contentType: 'text/plain; charset=utf-8' };
  }

  const filePath = path.resolve(PUBLIC_DIR, relativePath);
  const publicPrefix = `${PUBLIC_DIR}${path.sep}`;
  if (!filePath.startsWith(publicPrefix)) {
    return { status: 403, filePath: null, contentType: 'text/plain; charset=utf-8' };
  }

  return { status: 200, filePath, contentType };
}

function securityHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), microphone=()',
    'Content-Security-Policy': `default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; script-src 'self'; style-src 'self'; worker-src 'self'; connect-src 'self' ${API_ORIGIN} ${INFERENCE_ORIGIN}; base-uri 'self'; frame-ancestors 'none'`
  };
}

export function createAppServer() {
  return createHttpServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Método no permitido');
      return;
    }

    const resolved = resolvePublicPath(req.url);
    if (resolved.status !== 200) {
      res.writeHead(resolved.status, { 'Content-Type': resolved.contentType, 'Cache-Control': 'no-store' });
      res.end(resolved.status === 404 ? 'No encontrado' : 'Solicitud no válida');
      return;
    }

    try {
      const body = req.url.split('?')[0] === '/config.js'
        ? Buffer.from(`window.APP_CONFIG = ${JSON.stringify({apiBaseUrl:API_ORIGIN,uploadBaseUrl:API_ORIGIN,publicDemoOnly:PUBLIC_DEMO_ONLY,inferenceApiUrl:INFERENCE_ORIGIN})};`)
        : await readFile(resolved.filePath);
      res.writeHead(200, {
        ...securityHeaders(resolved.contentType),
        'Content-Length': body.byteLength
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('No se pudo leer el recurso');
    }
  });
}

export async function startServer(port = Number(process.env.PORT) || DEFAULT_PORT) {
  const server = createAppServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  console.log(`Prototipo local disponible en http://${HOST}:${actualPort}`);
  console.log('Las capturas se quedan en la memoria del navegador; este servidor solo sirve la interfaz.');
  return server;
}

const thisFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile === thisFile) {
  startServer().catch((error) => {
    console.error(`No se pudo iniciar el servidor: ${error.message}`);
    process.exitCode = 1;
  });
}

export { DEFAULT_PORT, HOST, PUBLIC_DIR, resolvePublicPath };
