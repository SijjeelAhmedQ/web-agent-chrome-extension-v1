// Site benchmark — the agent on websites it was never set up for: fixed tasks on public demo sites, each one checked
// on the site itself (the page's address or what it shows), never by taking the agent's word. It says whether the
// extension works on "any website", and shows what broke when a change makes one site worse. Results are appended to
// site-bench-results.jsonl.
//
// Setup (once): Chrome with its debugging port, the extension (dist/) loaded, a model set, the side panel open:
//   chrome.exe --user-data-dir=<a folder> --remote-debugging-port=9222
// Then: node scripts/site-bench.mjs <label> [site names, e.g. saucedemo] [task numbers, e.g. 1,3]
// Cost: about a third of a cent per task on a small model — ~3 cents for all.
// The demo sites publish their test logins; their saves are test data. Approvals are pressed on these sites only.
import { appendFileSync } from 'node:fs';

const [, , label = 'run', onlySites = '', onlyTasks = ''] = process.argv;

/**
 * Each task: what the user types, where it starts, and how the site shows it worked — `url` (part of the address),
 * `page` (an expression run on the page, true when it worked) or `answer` (a pattern the agent's answer must have,
 * for questions), or `answerFrom` (an expression on the page after the task giving what the answer must hold). `before`: run on the page first (a clean start: logged out, cart emptied).
 */
const SITES = [
  {
    name: 'saucedemo',
    host: 'saucedemo.com',
    tasks: [
      {
        ask: 'Log in with username standard_user and password secret_sauce',
        start: 'https://www.saucedemo.com/',
        before: `localStorage.clear(); document.cookie.split(';').forEach((c) => (document.cookie = c.split('=')[0] + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/')); location.reload();`,
        url: '/inventory.html',
      },
      { ask: 'Sort the products by price, low to high', start: 'https://www.saucedemo.com/inventory.html', page: `document.querySelector('.inventory_item_price')?.textContent.trim() === '$7.99'` },
      { ask: 'What is the price of the Sauce Labs Fleece Jacket?', start: 'https://www.saucedemo.com/inventory.html', answer: /49\.99/ },
      {
        ask: 'Add the Sauce Labs Backpack to the cart',
        start: 'https://www.saucedemo.com/inventory.html',
        before: `localStorage.removeItem('cart-contents'); location.reload();`,
        page: `document.querySelector('.shopping_cart_badge')?.textContent.trim() === '1'`,
      },
      {
        ask: 'Open the cart, go to checkout, fill First Name "Test", Last Name "User" and Zip "12345", then continue to the overview',
        start: 'https://www.saucedemo.com/inventory.html',
        url: '/checkout-step-two.html',
      },
    ],
  },
  {
    name: 'the-internet',
    host: 'the-internet.herokuapp.com',
    tasks: [
      { ask: 'Choose "Option 2" in the dropdown', start: 'https://the-internet.herokuapp.com/dropdown', page: `document.querySelector('#dropdown')?.value === '2'` },
      { ask: 'Tick both checkboxes', start: 'https://the-internet.herokuapp.com/checkboxes', page: `[...document.querySelectorAll('#checkboxes input')].every((c) => c.checked)` },
      { ask: 'Log in with username tomsmith and password SuperSecretPassword!', start: 'https://the-internet.herokuapp.com/login', url: '/secure' },
      { ask: 'Click Start and tell me the text that appears after loading', start: 'https://the-internet.herokuapp.com/dynamic_loading/1', answer: /hello world/i },
      { ask: 'How many rows does the first table on this page have, not counting the header?', start: 'https://the-internet.herokuapp.com/tables', answer: /\b4\b|\bfour\b/i },
    ],
  },
  {
    // A real application's demo (an HR system): menus inside menus, filters, a form that saves, date pickers in the
    // site's own format — what “any website” means beyond the easy cases.
    name: 'orangehrm',
    host: 'opensource-demo.orangehrmlive.com',
    tasks: [
      {
        ask: 'Log in with username Admin and password admin123',
        start: 'https://opensource-demo.orangehrmlive.com/web/index.php/auth/logout',
        url: '/dashboard/index',
      },
      {
        ask: 'Open the Admin page and show only the users whose User Role is ESS',
        start: 'https://opensource-demo.orangehrmlive.com/web/index.php/dashboard/index',
        page: `(() => { const r = [...document.querySelectorAll('.oxd-table-body .oxd-table-row')]; return location.pathname.includes('/admin/') && r.length > 0 && r.every((x) => /\\bESS\\b/.test(x.innerText)); })()`,
      },
      {
        ask: 'How many job titles are set up in this system?',
        start: 'https://opensource-demo.orangehrmlive.com/web/index.php/dashboard/index',
        // The number the Job Titles list shows (“(29) Records Found”) — the demo's data changes, so it is read now.
        answerFrom: `document.body.innerText.match(/\\((\\d+)\\) Records? Found/)?.[1] ?? ''`,
      },
      {
        ask: 'Add a new employee with first name "Bench" and last name "Tester" and save it',
        start: 'https://opensource-demo.orangehrmlive.com/web/index.php/dashboard/index',
        url: '/pim/viewPersonalDetails',
      },
      {
        ask: 'Open the Leave List and set the date range from 1 January 2020 to 31 December 2020, then search',
        start: 'https://opensource-demo.orangehrmlive.com/web/index.php/dashboard/index',
        // Its date fields take the site's own format (yyyy-dd-mm by default): either way the two dates must be there.
        page: `(() => { const v = [...document.querySelectorAll('.oxd-date-input input')].map((i) => i.value); return location.pathname.includes('/leave/viewLeaveList') && v.length >= 2 && /2020/.test(v[0]) && /01.*01|01-01/.test(v[0]) && /2020/.test(v[1]) && /31/.test(v[1]) && /12/.test(v[1]); })()`,
      },
    ],
  },
];

const list = async () => (await fetch('http://127.0.0.1:9222/json/list')).json();
async function session(match) {
  const t = (await list()).find((x) => x.type === 'page' && x.url.includes(match));
  if (!t) throw new Error(`no tab with ${match}`);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let n = 0;
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++n;
      const on = (m) => {
        const d = JSON.parse(m.data);
        if (d.id !== id) return;
        ws.removeEventListener('message', on);
        resolve(d.result);
      };
      ws.addEventListener('message', on);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const ev = async (expression) => (await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }))?.result?.value;
  return { ws, call, ev };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The tab the agent works in: the one that is not the side panel, the options page or Chrome's own. */
async function workTab() {
  const t = (await list()).find((x) => x.type === 'page' && /^https?:/.test(x.url));
  if (!t) throw new Error('no web page tab to work in');
  return session(t.url);
}

const rows = [];
for (const site of SITES) {
  if (onlySites && !onlySites.split(',').includes(site.name)) continue;
  for (const [i, task] of site.tasks.entries()) {
    if (onlyTasks && !onlyTasks.split(',').includes(String(i + 1))) continue;
    const id = `${site.name}#${i + 1}`;
    // The same start each time.
    let tab = await workTab();
    await tab.call('Page.enable');
    // In front: the side panel's agent works on the tab that shows.
    await tab.call('Page.bringToFront');
    await tab.call('Page.navigate', { url: task.start });
    await sleep(3000);
    if (task.before) {
      await tab.ev(task.before);
      await sleep(2500);
    }
    tab.ws.close();

    const panel = await session('sidepanel.html');
    // Nothing still running from the task before (its next message would be taken as a reply to it).
    for (let w = 0; w < 20 && (await panel.ev(`document.body.innerText.includes('Esc to stop')`)); w++) {
      await panel.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 1`);
      await sleep(1500);
    }
    await panel.ev(`(async () => { [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '').trim() === 'Back to chat')?.click(); await new Promise((r) => setTimeout(r, 300)); [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.innerText).trim() === 'New chat')?.click(); await new Promise((r) => setTimeout(r, 800)); })()`);
    const t0 = Date.now();
    await panel.ev(`(async () => {
      const box = document.querySelector('textarea');
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      box.focus(); set.call(box, ${JSON.stringify(task.ask)}); box.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 300));
      [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Send' || b.innerText.trim() === 'Send').click();
    })()`);
    let rec = null;
    let asked = false;
    for (let w = 0; w < 100 && !rec; w++) {
      await sleep(3000);
      // A demo site: its approvals are pressed. A question to the user means a task given in full went unclear: stopped.
      const card = await panel.ev(`(() => { const a = document.querySelector('.approval'); if (!a) return ''; if (a.classList.contains('approval-ask')) return 'ask'; a.querySelector('.approval-actions .ant-btn-primary')?.click(); return 'ok'; })()`);
      if (card === 'ask' && !asked) {
        asked = true;
        // Esc stops the task (the panel's own shortcut), its question card with it.
        await panel.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), [...document.querySelectorAll('button')].find((b) => /\\bstop\\b/i.test(b.getAttribute('aria-label') || b.innerText))?.click(), 1`);
      }
      rec = await panel.ev(`chrome.storage.local.get('wa.history').then((s) => { const t = (s['wa.history'] || []).find((x) => x.request === ${JSON.stringify(task.ask)} && x.startedAt >= ${t0 - 2000} && x.endedAt); return t ? JSON.parse(JSON.stringify(t)) : null; })`);
    }
    panel.ws.close();

    // Checked on the site, not taken from the agent.
    tab = await workTab();
    await sleep(800);
    const at = (await tab.ev('location.href')) ?? '';
    const shown = task.page ? !!(await tab.ev(task.page)) : null;
    // The answer the page gives now (a count that changes): the agent's must hold it.
    const truth = task.answerFrom ? String((await tab.ev(task.answerFrom)) ?? '') : '';
    tab.ws.close();
    const answer = rec?.result ?? '';
    const ok = !!rec && (task.url ? at.includes(task.url) : task.page ? shown : task.answerFrom ? !!truth && new RegExp(`\\b${truth}\\b`).test(answer) : task.answer.test(answer));
    const cost = +(rec?.calls ?? []).reduce((n, c) => n + (c.cost ?? 0), 0).toFixed(5);
    const row = {
      task: id,
      ok,
      status: rec ? rec.status : 'timeout',
      ...(asked ? { asked: true } : {}),
      steps: rec?.steps.length ?? 0,
      secs: rec ? Math.round(((rec.endedAt ?? 0) - rec.startedAt) / 1000) : null,
      cost,
      at: at.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60),
      result: (answer || rec?.error || '').replace(/\s+/g, ' ').slice(0, 140),
    };
    rows.push(row);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${task.ask}\n     ${row.status}, ${row.steps} steps, ${row.secs}s, $${cost} — ${row.result}`);
  }
}
const passed = rows.filter((r) => r.ok).length;
const cost = +rows.reduce((n, r) => n + r.cost, 0).toFixed(4);
const bySite = Object.fromEntries(SITES.map((s) => [s.name, rows.filter((r) => r.task.startsWith(`${s.name}#`))]).filter(([, r]) => r.length).map(([n, r]) => [n, `${r.filter((x) => x.ok).length}/${r.length}`]));
console.log(`\nSCORE ${passed}/${rows.length} (${rows.length ? Math.round((passed / rows.length) * 100) : 0}%) · ${JSON.stringify(bySite)} · $${cost}`);
appendFileSync('site-bench-results.jsonl', JSON.stringify({ label, at: new Date().toISOString(), passed, total: rows.length, cost, rows }) + '\n');
process.exit(0);
