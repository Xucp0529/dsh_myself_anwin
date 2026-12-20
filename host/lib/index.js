import { createLanHost } from './host.js';

/**
 * Cordis plugin: an independent, LAN-only host. There is no auto-updater,
 * relay, tunnel, P2P or remote-computer module in this package.
 */
export const name = 'dsh-lan-host';
export const inject = [];

// Only these keys are accepted from Cordis configuration. Test-only escape
// hatches (loopback, address/port overrides) can only be injected via the
// explicit internal argument used by tests, never via plugin configuration.
const CONFIG_KEYS = ['dataDir'];

export function apply(ctx, config = {}, internal = undefined) {
  const logger = internal?.logger ?? ctx?.logger ?? console;
  const options = {};
  for (const key of CONFIG_KEYS) {
    if (config && Object.prototype.hasOwnProperty.call(config, key) && config[key] !== undefined) options[key] = config[key];
  }

  let host;
  try {
    host = createLanHost({ ...options, ...(internal || {}), logger });
  } catch (error) {
    const message = error?.message || String(error);
    logger.warn?.(`${name}: cannot initialize host: ${message}`);
    const statusView = () => ({
      state: 'error', address: null, port: null, url: null,
      instanceId: null, name: null, error: message,
    });
    return {
      start: async () => statusView(),
      stop: async () => ({ ...statusView(), state: 'stopped', error: null }),
      status: statusView,
      pairing: () => null,
      candidates: () => [],
      config: null,
      devices: null,
    };
  }
  let disposed = false;

  function report(status) {
    if (disposed) return;
    if (status.state === 'listening') {
      logger.info?.(`${name}: listening on ${status.url}`);
      return;
    }
    if (status.state === 'error') {
      logger.warn?.(`${name}: not listening: ${status.error}`);
      return;
    }
    if (status.state === 'needs-address') {
      const list = host.candidates().map((c) => `${c.name} ${c.address}`).join(', ');
      logger.info?.(`${name}: waiting for a LAN bind address; candidates: ${list || '(none)'}`);
    }
  }

  ctx.effect(() => {
    void host.start()
      .then((status) => {
        if (disposed) return host.stop();
        report(status);
        return status;
      })
      .catch((error) => {
        logger.warn?.(`${name}: start failed: ${error?.message || error}`);
      });
    return () => {
      disposed = true;
      return host.stop();
    };
  }, `${name}: lan server`);

  return host;
}
