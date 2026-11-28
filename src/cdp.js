// Real (isTrusted) mouse and keyboard input through the Chrome debugger API, the same mechanism DevTools-based tools use.
// Chrome shows a "started debugging this browser" bar on the work tab while attached; that bar is by design.
let tab = null;
let onLost = null;

chrome.debugger.onDetach.addListener((src, reason) => {
  if (src.tabId === tab) { tab = null; onLost?.(reason); }
});

const send = (method, params) => chrome.debugger.sendCommand({ tabId: tab }, method, params);

export const attached = () => tab !== null;

export async function attach(tabId, lost) {
  await chrome.debugger.attach({ tabId }, '1.3');
  tab = tabId;
  onLost = lost;
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {}); // work window isn't focused
}

export async function detach() {
  const id = tab;
  tab = null;
  if (id !== null) await chrome.debugger.detach({ tabId: id }).catch(() => {});
}

export async function click(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

// The field is focused and its text selected beforehand (prepare()), so inserting replaces what was there.
export const insert = (text) => send('Input.insertText', { text });

export async function enter() {
  const k = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
}

export const wheel = (deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 200, y: 200, deltaX: 0, deltaY });
