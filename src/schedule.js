/**
 * Cooperative yielding for long client-side jobs.
 *
 * MessageChannel posts a macrotask without setTimeout's 4 ms clamp, so frame
 * loops and progress bars still get painted between chunks while batches
 * finish as fast as the main thread allows.
 */

const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const waiters = [];

if (channel) {
  channel.port1.onmessage = () => {
    const resolve = waiters.shift();
    if (resolve) resolve();
  };
}

export function yieldToMain() {
  if (!channel) return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => {
    waiters.push(resolve);
    channel.port2.postMessage(0);
  });
}
