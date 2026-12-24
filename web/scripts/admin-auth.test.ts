import assert from "node:assert/strict";
import { test } from "bun:test";
import { AdminError, type ChatgptAuthorization, type ChatgptStatus } from "../src/admin/api";
import { accountRows, createChatgptConnection, type ChatgptApi } from "../src/admin/chatgptAuth";

const id = "registered-account-1234";
const saved = { client_id: id, label: `test@example.invalid · ${id}`, connected: true };
const idle: ChatgptStatus = {
  connected: false, active_client_id: null, accounts: [], pending: false, expires_at: null,
  error: null, welcome_required: false, usage_url: "https://chatgpt.com/settings/usage",
};
const active = { ...idle, connected: true, active_client_id: id, accounts: [saved], welcome_required: true };
const expires = Math.floor(Date.now() / 1000) + 600;
const waiting = { ...idle, pending: true, expires_at: expires };
const address = "http://127.0.0.1:49321/auth/callback";
const returning = `${address}?state=opaque&code=temporary`;
const registration = `${returning}&client_id=issued`;

function authorization(redirect = address): ChatgptAuthorization {
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.searchParams.set("redirect_uri", redirect);
  return { authorization_url: url.href, expires_at: expires, loopback_available: true };
}

function connection(methods: Partial<ChatgptApi>) {
  const unexpected = async (): Promise<never> => { throw new Error("Unexpected request"); };
  return createChatgptConnection({
    chatgptStatus: async () => idle,
    chatgptStart: async () => authorization(),
    chatgptCancel: unexpected, chatgptCallback: unexpected, chatgptSelect: unexpected,
    chatgptLogout: unexpected, chatgptRemove: unexpected, chatgptAcknowledge: unexpected,
    ...methods,
  });
}

test("the active identity is not proof of plan access; duplicate labels stay distinct without exposing ids", () => {
  const other = "another-registration-1234";
  const accounts = [saved, { client_id: other, label: `test@example.invalid · ${other}`, connected: true },
    { client_id: "short", label: "未完成注册 · short", connected: false }];
  const rows = accountRows({ ...active, accounts, connected: false });
  assert.deepEqual(rows.map((row) => row.kind), ["identity", "saved", "reauthorize"]);
  assert.notEqual(rows[0].name, rows[1].name);
  for (const row of rows) assert.ok(!row.name.includes(row.id));
  assert.equal(accountRows(active)[0].kind, "active");
  assert.equal(accountRows({ ...active, accounts: [{ ...saved, connected: false }], connected: false })[0].kind, "reauthorize");
});

test("re-authorizing a saved registration accepts no client_id and sends the intact address for server validation", async () => {
  let received = "";
  const flow = connection({
    chatgptStatus: async () => ({ ...active, connected: false }),
    chatgptStart: async (client) => client === id ? authorization() : Promise.reject(),
    chatgptCallback: async (value) => { received = value; return active; },
  });
  await flow.refresh();
  await flow.begin(accountRows(flow.status()!)[0]);
  assert.equal(flow.attempt()?.port, "49321");
  flow.setRedirect(` ${returning} `);
  await flow.finish();
  assert.equal(received, returning);
  assert.equal(flow.status()?.connected, true);
  assert.equal(flow.attempt(), null);
  assert.equal(flow.redirect(), "");
});

test("new registration rejects partial and mismatched addresses without forwarding them or showing their secrets", async () => {
  let sent = 0;
  const flow = connection({ chatgptCallback: async () => { sent++; return active; } });
  await flow.refresh();
  await flow.begin();
  for (const invalid of [returning, registration.replace("49321", "49322"), registration.replace("127.0.0.1", "example.invalid"),
    registration.replace("callback", "other"), registration.replace("state=opaque", "state="), `${registration}#fragment`]) {
    flow.setRedirect(invalid);
    await flow.finish();
    assert.ok(flow.error());
    assert.ok(!flow.error().includes("temporary"));
    assert.equal(sent, 0);
  }
  flow.setRedirect(registration);
  await flow.finish();
  assert.equal(sent, 1);
  assert.equal(flow.error(), "");
});

test("a pending login recovered after reload permits a returning account without inventing a link or port", async () => {
  const flow = connection({ chatgptStatus: async () => waiting, chatgptCallback: async () => active });
  await flow.refresh();
  assert.ok(flow.attempt());
  assert.ok(!flow.attempt()?.href && !flow.attempt()?.port);
  flow.setRedirect(returning);
  await flow.finish();
  assert.equal(flow.status()?.connected, true);
});

test("a loopback completion clears a partially pasted callback and an earlier poll failure", async () => {
  let current = idle;
  let offline = false;
  const flow = connection({ chatgptStatus: async () => {
    if (offline) throw new Error(registration);
    return current;
  } });
  await flow.refresh();
  await flow.begin();
  flow.setRedirect(registration);
  offline = true;
  await flow.poll();
  assert.ok(flow.refreshError());
  assert.equal(flow.redirect(), registration);
  offline = false;
  current = active;
  await flow.poll();
  assert.equal(flow.refreshError(), "");
  assert.equal(flow.redirect(), "");
  assert.equal(flow.attempt(), null);
  assert.equal(flow.status()?.welcome_required, true);
});

test("cancel wins over a stale status read, even when the post-cancel refresh fails", async () => {
  const old = Promise.withResolvers<ChatgptStatus>();
  let reads = 0;
  const flow = connection({
    chatgptStatus: async () => {
      if (++reads === 1) return idle;
      if (reads === 2) return old.promise;
      throw new Error("offline");
    },
    chatgptCancel: async () => {},
  });
  await flow.refresh();
  await flow.begin();
  flow.setRedirect(registration);
  const poll = flow.poll();
  await flow.cancel();
  old.resolve(waiting);
  await poll;
  assert.equal(flow.attempt(), null);
  assert.equal(flow.redirect(), "");
  assert.ok(flow.refreshError());
  assert.ok(flow.notice());
});

test("replacement and server-confirmed expiry discard the previous link, URL and callback errors", async () => {
  let current = idle;
  let offline = false;
  const flow = connection({ chatgptStatus: async () => offline ? Promise.reject() : current });
  await flow.refresh();
  await flow.begin();
  flow.setRedirect(returning);
  await flow.finish();
  current = { ...waiting, expires_at: expires + 10 };
  await flow.poll();
  assert.equal(flow.redirect(), "");
  assert.equal(flow.error(), "");
  assert.ok(!flow.attempt()?.href);
  flow.setRedirect(registration);
  offline = true;
  await flow.poll();
  assert.equal(flow.redirect(), registration);
  offline = false;
  current = idle;
  await flow.poll();
  assert.equal(flow.attempt(), null);
  assert.equal(flow.redirect(), "");
  assert.ok(flow.notice());
});

test("an ahead-of-server clock cannot discard a still-pending callback", async () => {
  const earlier = expires - 3600;
  const flow = connection({
    chatgptStart: async () => ({ ...authorization(), expires_at: earlier }),
    chatgptStatus: async () => ({ ...waiting, expires_at: earlier }),
    chatgptCallback: async () => active,
  });
  await flow.refresh();
  flow.setRedirect(registration);
  await flow.poll();
  assert.equal(flow.redirect(), registration);
  await flow.finish();
  assert.equal(flow.status()?.connected, true);
});

test("cancelling an already completed exchange does not announce the account was cancelled", async () => {
  const exchange = Promise.withResolvers<ChatgptStatus>();
  let current: ChatgptStatus = waiting;
  const flow = connection({
    chatgptStatus: async () => current,
    chatgptCallback: () => exchange.promise,
    chatgptCancel: async () => { current = active; },
  });
  await flow.refresh();
  flow.setRedirect(registration);
  const first = flow.finish();
  await flow.cancel();
  exchange.resolve(active);
  await first;
  assert.equal(flow.status()?.active_client_id, id);
  assert.doesNotMatch(flow.notice(), /已取消/);
  assert.equal(flow.redirect(), "");
});

test("a rejected callback remains correctable only while the same authorization is still pending", async () => {
  let current: ChatgptStatus = waiting;
  const flow = connection({
    chatgptStatus: async () => current,
    chatgptCallback: async () => { throw new AdminError(400, `invalid: ${registration}`); },
  });
  await flow.refresh();
  flow.setRedirect(returning);
  await flow.finish();
  assert.ok(flow.error());
  assert.ok(!flow.error().includes("temporary"));
  assert.equal(flow.redirect(), returning);
  current = idle;
  flow.setRedirect(`${address}?state=opaque&error=access_denied`);
  await flow.finish();
  assert.equal(flow.attempt(), null);
  assert.equal(flow.redirect(), "");
  assert.ok(flow.error());
});

test("a second submit is ignored; a late callback cannot clobber a new login after cancellation", async () => {
  const exchange = Promise.withResolvers<ChatgptStatus>();
  let writes = 0;
  const flow = connection({
    chatgptCallback: async () => { writes++; return exchange.promise; },
    chatgptCancel: async () => {},
  });
  await flow.refresh();
  await flow.begin();
  flow.setRedirect(registration);
  const first = flow.finish();
  const second = flow.finish();
  await flow.cancel();
  await flow.begin();
  assert.equal(flow.redirect(), "");
  flow.setRedirect("new draft");
  exchange.resolve(active);
  await Promise.all([first, second]);
  assert.equal(writes, 1);
  assert.equal(flow.redirect(), "new draft");
  assert.equal(flow.status()?.connected, false);
  assert.ok(flow.attempt()?.href);
});

test("untrusted login destinations and redirect ports are never made navigable", async () => {
  for (const bad of [authorization("http://example.invalid:1234/auth/callback"),
    { ...authorization(), authorization_url: "https://auth.openai.com.example.invalid/api/accounts/authorize" }]) {
    const flow = connection({ chatgptStart: async () => bad });
    await flow.refresh();
    await flow.begin();
    assert.ok(!flow.attempt()?.href);
    assert.ok(flow.error());
  }
});

test("leaving the screen scrubs the draft and ignores an outstanding status response", async () => {
  const old = Promise.withResolvers<ChatgptStatus>();
  let reads = 0;
  const flow = connection({ chatgptStatus: async () => ++reads === 1 ? waiting : old.promise });
  await flow.refresh();
  flow.setRedirect(returning);
  const pending = flow.poll();
  flow.dispose();
  old.resolve(active);
  await pending;
  assert.equal(flow.attempt(), null);
  assert.equal(flow.redirect(), "");
  assert.ok(!flow.status()?.connected);
});

test("a late manual error does not contradict an already confirmed loopback login", async () => {
  let current: ChatgptStatus = waiting;
  const flow = connection({
    chatgptStatus: async () => current,
    chatgptCallback: async () => { throw new AdminError(400, "没有待完成授权"); },
  });
  await flow.refresh();
  flow.setRedirect(returning);
  current = active;
  await flow.finish();
  assert.equal(flow.status()?.connected, true);
  assert.equal(flow.error(), "");
  assert.equal(flow.redirect(), "");
});

test("successful exchange clears its secrets even if another session immediately starts a login", async () => {
  const flow = connection({ chatgptCallback: async () => ({ ...active, pending: true, expires_at: expires }) });
  await flow.refresh();
  await flow.begin();
  flow.setRedirect(registration);
  await flow.finish();
  assert.equal(flow.redirect(), "");
  assert.ok(flow.attempt() && !flow.attempt()?.href);
});

test("manual refresh recovers a failed login start without replaying the write", async () => {
  let starts = 0;
  const flow = connection({ chatgptStart: async () => { starts++; throw new AdminError(400, "无法启动回调监听"); } });
  await flow.refresh();
  await flow.begin();
  assert.ok(flow.error());
  await flow.refresh();
  assert.equal(flow.error(), "");
  assert.equal(starts, 1);
});

test("failed first-use acknowledgement remains visible and can be retried without signing in again", async () => {
  let attempts = 0;
  const flow = connection({
    chatgptStatus: async () => active,
    chatgptAcknowledge: async () => { if (++attempts === 1) throw new AdminError(0, "offline"); },
  });
  await flow.refresh();
  await flow.acknowledge();
  assert.ok(flow.error());
  assert.equal(flow.status()?.welcome_required, true);
  await flow.acknowledge();
  assert.equal(flow.error(), "");
  assert.equal(flow.status()?.welcome_required, false);
});
