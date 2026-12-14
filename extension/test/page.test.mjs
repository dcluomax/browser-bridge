import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { build } from 'esbuild';

let responses = [];
let injectionError;
const event = () => {
  const listeners = new Set();
  return { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener), emit: (...args) => { for (const listener of listeners) listener(...args); } };
};
globalThis.chrome = {
  action: {},
  tabs: { onUpdated: event(), onCreated: event(), onActivated: event(), get: async () => ({ status: 'complete' }), captureVisibleTab: async () => '' },
  debugger: { onDetach: event(), onEvent: event(), attach: async () => {}, detach: async () => {}, sendCommand: async () => ({}) },
  webNavigation: { onCommitted: event(), onDOMContentLoaded: event(), onErrorOccurred: event() },
  webRequest: { onHeadersReceived: event(), onResponseStarted: event() },
  scripting: {
    executeScript: async (request) => {
      if (injectionError) throw injectionError;
      return request.files ? [] : responses;
    },
  },
};
const bundle = await build({ entryPoints: ['src/background/page.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { callAllFrames, callFrame, captureScreenshot, watchNavigation } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const tab = { id: 1, url: 'https://example.test/' };

function screenshotFixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const target = { ...tab, windowId: 7, active: true };
  const direct = Promise.withResolvers();
  const png = readFileSync('static/icons/icon-128.png').toString('base64');
  const calls = [];
  t.mock.method(chrome.debugger, 'sendCommand', async (_tab, method, params) => {
    calls.push({ method, params });
    if (method === 'Page.captureScreenshot') return direct.promise;
    if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 7, pageY: 42, clientWidth: 128, clientHeight: 128 } };
    return {};
  });
  t.mock.method(chrome.tabs, 'get', async () => target);
  const visible = t.mock.method(chrome.tabs, 'captureVisibleTab', async () => `data:image/png;base64,${png}`);
  const bitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 128, height: 128, close() {} });
  t.after(() => {
    chrome.debugger.onDetach.emit({ tabId: target.id }, 'target_closed');
    globalThis.createImageBitmap = bitmap;
  });
  return { target, direct, png, calls, visible };
}

test('active viewport returns the original image without a layout read, binary re-encode or late fallback', async (t) => {
  const { target, direct, png, calls, visible } = screenshotFixture(t);
  const encode = t.mock.method(globalThis, 'btoa');
  direct.resolve({ data: png });
  assert.deepEqual(await captureScreenshot(target, { format: 'png' }), {
    data: png, mimeType: 'image/png', width: 128, height: 128, background: false,
  });
  t.mock.timers.tick(31_000);
  await flush();
  assert.equal(calls.some(({ method }) => method === 'Page.getLayoutMetrics'), false);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(visible.mock.callCount(), 0);
});

test('a stalled active viewport can finish through the same visible tab before the CDP timeout', async (t) => {
  const { target, direct, png, visible } = screenshotFixture(t);
  const shot = captureScreenshot(target, { format: 'png' });
  await flush();
  t.mock.timers.tick(4_000);
  await flush();
  assert.equal(visible.mock.callCount(), 1);
  assert.deepEqual(visible.mock.calls[0].arguments, [target.windowId, { format: 'png' }]);
  assert.equal((await shot).data, png);
  direct.resolve({ data: png });
});

test('a switch away and back discards the window capture and retains the targeted result', async (t) => {
  const { target, direct, png, visible } = screenshotFixture(t);
  visible.mock.mockImplementation(async () => {
    chrome.tabs.onActivated.emit({ windowId: target.windowId, tabId: 2 });
    chrome.tabs.onActivated.emit({ windowId: target.windowId, tabId: target.id });
    return 'data:image/png;base64,AAAA';
  });
  const shot = captureScreenshot(target, { format: 'png' });
  await flush();
  t.mock.timers.tick(4_000);
  await flush();
  assert.equal(visible.mock.callCount(), 1);
  direct.resolve({ data: png });
  assert.equal((await shot).data, png);
});

test('a delayed active-tab check cannot start a window capture after CDP has finished', async (t) => {
  const { target, direct, png, visible } = screenshotFixture(t);
  const checking = Promise.withResolvers();
  chrome.tabs.get.mock.mockImplementation(() => checking.promise);
  const shot = captureScreenshot(target, { format: 'png' });
  await flush();
  t.mock.timers.tick(4_000);
  await flush();
  assert.equal(chrome.tabs.get.mock.callCount(), 1);
  direct.resolve({ data: png });
  assert.equal((await shot).data, png);
  checking.resolve(target);
  await flush();
  assert.equal(visible.mock.callCount(), 0);
});

test('a slow background capture uses the scrolled viewport, never the active window', async (t) => {
  const { target, direct, png, calls, visible } = screenshotFixture(t);
  const shot = captureScreenshot({ ...target, active: false }, { format: 'png' });
  await flush();
  t.mock.timers.tick(4_000);
  await flush();
  direct.resolve({ data: png });
  assert.equal((await shot).background, true);
  assert.equal(visible.mock.callCount(), 0);
  assert.deepEqual(calls.find(({ method }) => method === 'Page.captureScreenshot').params.clip,
    { x: 7, y: 42, width: 128, height: 128, scale: 1 });
});

test('strict multi-frame reads reject partial errors instead of claiming absence', async () => {
  responses = [{ frameId: 0, result: { ok: false } }, { frameId: 3, result: { err: 'frame unavailable' } }];
  await assert.rejects(callAllFrames(tab, 'hasText', ['missing'], true), /Frame 3 could not be read/);
  assert.deepEqual(await callAllFrames(tab, 'hasText', ['missing']), [{ frameId: 0, result: false }]);
});

test('strict reads require a readable main frame', async () => {
  responses = [{ frameId: 3, result: { ok: false } }];
  await assert.rejects(callAllFrames(tab, 'hasText', ['missing'], true), /main frame could not be read/);
  responses = [];
  await assert.rejects(callAllFrames(tab, 'hasText', ['missing'], true), /main frame could not be read/);
});

test('strict reads preserve false results from successful frames', async () => {
  responses = [{ frameId: 3, result: { ok: false } }, { frameId: 0, result: { ok: false } }];
  assert.deepEqual(await callAllFrames(tab, 'hasText', ['missing'], true), [{ frameId: 0, result: false }, { frameId: 3, result: false }]);
});

test('single-frame missing or failed results stay errors', async () => {
  responses = [{ frameId: 0, result: { err: 'invalid selector' } }];
  await assert.rejects(callFrame(tab, 0, 'locate', []), /invalid selector/);
  responses = [];
  await assert.rejects(callFrame(tab, 0, 'locate', []), /did not return a result/);
});

test('permission failures are not swallowed by strict reads', async () => {
  injectionError = new Error('Cannot access contents of the page');
  try {
    await assert.rejects(callAllFrames(tab, 'hasText', ['missing'], true), /cannot be scripted/);
  } finally {
    injectionError = undefined;
  }
});

test('matching document events wake a pending navigation without a timer tick or a tab lookup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const get = t.mock.method(chrome.tabs, 'get');
  const frame = { tabId: 1, frameId: 0, url: 'https://example.test/next' };
  const watcher = watchNavigation(1, frame.url);
  try {
    let result;
    const waiting = watcher.wait(100, 1000, 'domcontentloaded').then((value) => { result = value; });
    chrome.tabs.onUpdated.emit(1, { status: 'loading' });
    await flush();
    chrome.webRequest.onResponseStarted.emit({ ...frame, type: 'main_frame', requestId: 'r1', statusCode: 200 });
    chrome.webNavigation.onCommitted.emit(frame);
    chrome.webNavigation.onDOMContentLoaded.emit({ ...frame, frameId: 2 });
    await flush();
    assert.equal(result, undefined);
    chrome.webNavigation.onDOMContentLoaded.emit(frame);
    await flush();
    assert.equal(result?.loaded, true);
    assert.equal(result.status, 200);
    assert.equal(get.mock.callCount(), 0);
    await waiting;
  } finally {
    watcher.dispose();
  }
});

test('a missing completion event still resolves via bounded tab checks, not DOMContentLoaded alone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let status = 'loading';
  const get = t.mock.method(chrome.tabs, 'get', async () => ({ status }));
  const frame = { tabId: 1, frameId: 0, url: 'https://example.test/slow' };
  const watcher = watchNavigation(1, frame.url);
  try {
    chrome.webRequest.onResponseStarted.emit({ ...frame, type: 'main_frame', requestId: 'r2', statusCode: 200 });
    chrome.webNavigation.onCommitted.emit(frame);
    chrome.webNavigation.onDOMContentLoaded.emit(frame);
    const waiting = watcher.wait(100, 2000, 'load');
    for (let i = 0; i < 20; i++) {
      t.mock.timers.tick(50);
      await flush();
    }
    assert.ok(get.mock.callCount() <= 6);
    status = 'complete';
    t.mock.timers.tick(250);
    const result = await waiting;
    assert.equal(result.loaded, true);
    assert.ok(result.loadMs >= 1000 && result.loadMs <= 1250);
  } finally {
    watcher.dispose();
  }
});

test('navigation ignores the replaced document abort and captures the final response', async () => {
  const watcher = watchNavigation(1, 'https://example.test/next');
  try {
    chrome.webNavigation.onErrorOccurred.emit({ tabId: 1, frameId: 0, url: 'about:blank', error: 'Error code 2152398850' });
    chrome.webRequest.onHeadersReceived.emit({ tabId: 1, type: 'main_frame', url: 'https://example.test/next', requestId: 'new', statusCode: 302 });
    chrome.webRequest.onHeadersReceived.emit({ tabId: 1, type: 'main_frame', url: 'https://example.test/final', requestId: 'new', statusCode: 200 });
    chrome.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0, url: 'https://example.test/final' });
    chrome.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0, url: 'https://example.test/final' });
    const result = await watcher.wait(0, 100, 'domcontentloaded');
    assert.equal(result.loaded, true);
    assert.equal(result.status, 200);
    assert.equal(result.error, undefined);
  } finally {
    watcher.dispose();
  }
});

test('an aborted navigation without a new commit cannot inherit old complete state', async () => {
  const watcher = watchNavigation(1, 'https://example.test/next');
  try {
    chrome.tabs.onUpdated.emit(1, { status: 'loading' });
    chrome.webNavigation.onErrorOccurred.emit({ tabId: 1, frameId: 0, url: 'https://example.test/next', error: 'Error code 2152398850' });
    const result = await watcher.wait(0, 10, 'load');
    assert.equal(result.loaded, false);
    assert.match(result.error, /2152398850/);
  } finally {
    watcher.dispose();
  }
});

test('response-started supplies status for a cached response with no header event', async () => {
  const watcher = watchNavigation(1, 'https://example.test/next');
  try {
    chrome.webRequest.onResponseStarted.emit({ tabId: 1, type: 'main_frame', url: 'https://example.test/next', requestId: 'cache', statusCode: 200 });
    chrome.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0, url: 'https://example.test/next' });
    chrome.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0, url: 'https://example.test/next' });
    assert.equal((await watcher.wait(0, 100, 'domcontentloaded')).status, 200);
  } finally {
    watcher.dispose();
  }
});

test('Firefox redirect document events may precede the final HTTP response', async () => {
  const watcher = watchNavigation(1, 'https://example.test/redirect');
  try {
    chrome.tabs.onUpdated.emit(1, { status: 'loading' });
    chrome.webRequest.onHeadersReceived.emit({ tabId: 1, type: 'main_frame', url: 'https://example.test/redirect', requestId: 'redirect', statusCode: 302 });
    chrome.webNavigation.onErrorOccurred.emit({ tabId: 1, frameId: 0, url: 'https://example.test/redirect', error: 'Error code 2152398850' });
    chrome.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0, url: 'https://example.test/final' });
    chrome.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0, url: 'https://example.test/final' });
    const waiting = watcher.wait(0, 1000, 'domcontentloaded');
    setTimeout(() => chrome.webRequest.onResponseStarted.emit({ tabId: 1, type: 'main_frame', url: 'https://example.test/final', requestId: 'redirect', statusCode: 200 }), 20);
    const result = await waiting;
    assert.equal(result.loaded, true);
    assert.equal(result.status, 200);
    assert.equal(result.error, undefined);
  } finally {
    watcher.dispose();
  }
});

test('DOMContentLoaded alone does not invent an HTTP response', async () => {
  const watcher = watchNavigation(1, 'https://example.test/next');
  try {
    chrome.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0, url: 'https://example.test/next' });
    chrome.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0, url: 'https://example.test/next' });
    const waiting = watcher.wait(0, 1000, 'domcontentloaded');
    setTimeout(() => chrome.webRequest.onHeadersReceived.emit({ tabId: 1, type: 'main_frame', url: 'https://example.test/next', requestId: 'late', statusCode: 404 }), 20);
    const result = await waiting;
    assert.equal(result.status, 404);
    assert.equal(result.loaded, true);
  } finally {
    watcher.dispose();
  }
});

test('navigation to a URL with a #fragment correlates with fragment-free HTTP response', async () => {
  const watcher = watchNavigation(1, 'https://app.diagrams.net/#');
  try {
    chrome.tabs.onUpdated.emit(1, { status: 'loading' });
    chrome.webRequest.onHeadersReceived.emit({ tabId: 1, type: 'main_frame', url: 'https://app.diagrams.net/', requestId: 'hash-nav', statusCode: 200 });
    chrome.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0, url: 'https://app.diagrams.net/#' });
    chrome.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0, url: 'https://app.diagrams.net/#' });
    chrome.tabs.onUpdated.emit(1, { status: 'complete' });
    const result = await watcher.wait(0, 100, 'load');
    assert.equal(result.loaded, true);
    assert.equal(result.status, 200);
    assert.equal(result.error, undefined);
  } finally {
    watcher.dispose();
  }
});

test('PWA service-worker navigation completes with status=null when no webRequest event fires', async () => {
  const watcher = watchNavigation(1, 'https://app.diagrams.net/#');
  try {
    chrome.tabs.onUpdated.emit(1, { status: 'loading' });
    chrome.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0, url: 'https://app.diagrams.net/#' });
    chrome.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0, url: 'https://app.diagrams.net/#' });
    chrome.tabs.onUpdated.emit(1, { status: 'complete' });
    const result = await watcher.wait(0, 1000, 'load');
    assert.equal(result.loaded, true);
    assert.equal(result.status, null);
    assert.equal(result.error, undefined);
  } finally {
    watcher.dispose();
  }
});

test('callFrame accepts forward-compatible newer content.js on disk without script_error loop', async () => {
  const prevBb = globalThis.__bb;
  const prevExec = chrome.scripting.executeScript;
  try {
    let injectedFiles = 0;
    chrome.scripting.executeScript = async (req) => {
      if (req.files) {
        injectedFiles++;
        globalThis.__bb = { version: '9.9.9', snapshot: () => ({ text: 'pong-newer' }) };
        return [];
      }
      return [{ frameId: 0, result: await req.func(...req.args) }];
    };
    globalThis.__bb = { version: '0.1.0', snapshot: () => ({ text: 'old' }) };
    const out = await callFrame({ id: 1, url: 'https://example.com' }, 0, 'snapshot');
    assert.deepEqual(out, { text: 'pong-newer' });
    assert.equal(injectedFiles, 1);
  } finally {
    globalThis.__bb = prevBb;
    chrome.scripting.executeScript = prevExec;
  }
});

