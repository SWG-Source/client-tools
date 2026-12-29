// Classification for generating optional pin catalogs only. A normal launch
// follows the selected installation's configuration and never consults this
// list to decide whether a named archive exists or may be mounted.
const retail = /^(?:sku[0-3](?:_client)?\.toc|(?:bottom|default_patch|data_(?:(?:animation|music|other|sample|skeletal_mesh|static_mesh|texture|sku[0-3])_)?\d+|(?:patch|hotfix)_(?:sku[0-3]_)?\d+(?:_(?:client|shared))?(?:_\d+)?)\.tre)$/i;

export function classicRole(name) {
  if (typeof name !== 'string') return null;
  if (retail.test(name)) return 'stock';
  return null;
}

export const STOCK_CONFIGS = Object.freeze(['client.cfg', 'login.cfg', 'live.cfg', 'preload.cfg', 'options.cfg', 'user.cfg']);
export const CLASSIC_CONFIGS = Object.freeze([...STOCK_CONFIGS, 'custom.cfg']);
