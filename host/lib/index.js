import { createLanHost } from './host.js';

/**
 * Cordis plugin: an independent, LAN-only host. There is no auto-updater,
 * relay, tunnel, P2P or remote-computer module in this package.
 */
export const name = 'dsh-lan-host';
export const inject = [];

export function apply(ctx, config = {}) {
  const logger = config.logger ?? ctx?.logger ?? console;
  const host = createLanHost({ ...config, logger });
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
