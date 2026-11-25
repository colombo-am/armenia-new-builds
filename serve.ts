/**
 * Serve web/ on http://localhost:<port> for both IPv4 (127.0.0.1) and IPv6 (::1), local machine only.
 *
 * Usage: node serve.ts [port]   (default 5190; the PORT environment variable is used when no argument is given)
 */
import { createReadStream, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";

export const WEB = join(import.meta.dirname, "web");
export const DEFAULT_PORT = 5190;

export const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".sqlite": "application/vnd.sqlite3",
};

const HEADERS = {
  "Cache-Control": "no-cache, no-store, must-revalidate",
  Pragma: "no-cache",
  Expires: "0",
  "X-Content-Type-Options": "nosniff",
};

function reply(res: ServerResponse, status: number, message: string, extra: Record<string, string> = {}, head = false): void {
  res.writeHead(status, { ...HEADERS, "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(message), ...extra });
  res.end(head ? undefined : message);
}

/** Absolute path inside `root` for a URL path, or null when it escapes `root` or is malformed. */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const target = join(root, decoded);
  const base = realpathSync(root);
  let real: string;
  try {
    real = realpathSync(target);
  } catch {
    return target === root || target.startsWith(root + sep) ? target : null;
  }
  return real === base || real.startsWith(base + sep) ? real : null;
}

/** Request listener serving files under `root`. */
export function handler(root: string = WEB): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const head = req.method === "HEAD";
    if (req.method !== "GET" && !head) {
      reply(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    let file = resolveInside(root, url.pathname);
    if (!file) {
      reply(res, 400, "Bad Request", {}, head);
      return;
    }
    try {
      let st = statSync(file);
      if (st.isDirectory()) {
        if (!url.pathname.endsWith("/")) {
          reply(res, 301, "Moved Permanently", { Location: `${url.pathname}/${url.search}` }, head);
          return;
        }
        file = join(file, "index.html");
        st = statSync(file);
      }
      res.writeHead(200, {
        ...HEADERS,
        "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": st.size,
        "Last-Modified": st.mtime.toUTCString(),
      });
      if (head) {
        res.end();
        return;
      }
      const stream = createReadStream(file);
      stream.on("error", () => res.destroy());
      stream.pipe(res);
    } catch {
      reply(res, 404, "Not Found", {}, head);
    }
  };
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/** Start the IPv4 loopback server (required) and the IPv6 one (best effort); returns those that listen. */
export async function startServers(port: number, root: string = WEB): Promise<Server[]> {
  const v4 = createServer(handler(root));
  await listen(v4, port, "127.0.0.1");
  const servers = [v4];
  const v6 = createServer(handler(root));
  try {
    await listen(v6, port, "::1");
    servers.push(v6);
  } catch (e) {
    console.error(`IPv6 loopback not available: ${(e as Error).message}`);
  }
  return servers;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const arg = argv[0] ?? process.env.PORT;
  const port = arg === undefined || arg === "" ? DEFAULT_PORT : Number(arg);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`invalid port: ${arg}`);
    return 2;
  }
  try {
    await startServers(port);
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
  console.log(`Serving ${WEB} at http://localhost:${port}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
