import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (file) => readFile(new URL(file, root), 'utf8');

test('admin password field accepts mixed-case letters and digits on mobile', async () => {
  const html = await read('public/owner.html');
  assert.match(html, /id="loginPassword"[^>]*inputmode="text"/);
  assert.match(html, /autocapitalize="off"/);
  assert.match(html, /مراعاة الأحرف الكبيرة والصغيرة/);
});

test('admin API calls have a bounded timeout and explain common network failures', async () => {
  const js = await read('public/assets/admin.js');
  assert.match(js, /async function api\(url, options = \{\}, timeoutMs = 15000\)/);
  assert.match(js, /انتهت مهلة الاتصال بالخدمة/);
  assert.match(js, /تعذر الاتصال بالمتجر/);
  assert.match(js, /ليس لديك صلاحية لتنفيذ هذا الإجراء/);
});

test('admin dashboard is not revealed until its initial data has loaded', async () => {
  const js = await read('public/assets/admin.js');
  const login = js.slice(js.indexOf('async function login(event)'), js.indexOf('async function logout()'));
  assert.ok(login.indexOf('await loadAll()') < login.indexOf('showAdmin()'));
  assert.match(login, /showLogin\(\);[\s\S]*message\(\$\("loginMessage"\), detail, true\)/);
});

test('admin PIN is not committed to public source or example environment', async () => {
  const auth = await read('netlify/functions/admin-auth.mjs');
  const example = await read('.env.example');
  assert.match(auth, /process\.env\.LAMSA_ADMIN_PIN/);
  assert.match(example, /^LAMSA_ADMIN_PIN=$/m);
  assert.doesNotMatch(example, /Aa7797021321/);
});
