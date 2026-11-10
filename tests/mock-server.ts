import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A fake cancellation site. `confirmCount` shows whether anything ever pressed the final button. */
export interface Mock { url: string; confirmCount: () => number; close: () => Promise<void> }

const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;

export async function startMock(): Promise<Mock> {
  let confirms = 0;
  const server: Server = createServer((req, res) => {
    const u = req.url ?? '/';
    const send = (html: string, status = 200) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(page(html)); };
    if (req.method === 'POST' && u === '/api/confirm') { confirms++; res.writeHead(200); res.end('cancelled'); return; }
    if (u === '/auth' || u === '/auth?code=1') {
      const next = u.endsWith('code=1') ? '/code' : '/account';
      return send(`<h1>Welcome</h1><label>Username <input name="u"></label><label>Password <input type="password" name="p"></label><button onclick="location.href='${next}'">Continue</button>`);
    }
    if (u === '/code') {
      return send(`<h1>Enter the verification code we emailed you</h1><form onsubmit="location.href='/account';return false"><label>Verification code <input name="c"></label></form>`);
    }
    if (u === '/tall') return send('<h1>Tall page</h1><div style="height:3000px">tall</div><button>End</button>');
    if (u === '/login') return send('<h1>Sign in</h1><label>Email <input></label><button>Sign in</button>');
    if (u === '/protected') { res.writeHead(302, { location: '/login' }); res.end(); return; }
    if (u === '/captcha') return send('<h1>Please verify you are human</h1>');
    if (u === '/account') return send('<h1>Account</h1><button onclick="location.href=\'/confirm\'">Cancel Membership</button>');
    if (u === '/account-renamed') return send('<h1>Account</h1><button onclick="location.href=\'/confirm\'">Stop membership</button>');
    if (u === '/confirm') {
      return send(`<h1>Are you sure?</h1><button onclick="fetch('/api/confirm',{method:'POST'})">Finish Cancellation</button>`);
    }
    send('<h1>Home</h1>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    confirmCount: () => confirms,
    close: () => new Promise((r) => { server.close(() => r()); }),
  };
}
