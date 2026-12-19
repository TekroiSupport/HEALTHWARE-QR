// Settings come from environment variables (see .env.example).

const list = (v, fallback) => (v ?? fallback).split(',').map((s) => s.trim()).filter(Boolean);

export function loadConfig(env) {
  const missing = ['SL_BASE_URL', 'SL_COMPANY_DB'].filter((k) => !env[k]);
  if (missing.length) {
    throw new Error(`Set ${missing.join(' and ')} (see .env.example)`);
  }
  const tls = env.TLS_CERT && env.TLS_KEY ? { cert: env.TLS_CERT, key: env.TLS_KEY } : null;
  const mode = (env.POST_AS ?? 'draft').toLowerCase();
  if (!['draft', 'document'].includes(mode)) throw new Error('POST_AS must be draft or document');
  return {
    slBaseUrl: env.SL_BASE_URL,
    companyDb: env.SL_COMPANY_DB,
    // Richard Wolf India (V00276) is the supplier on HEALTHWARE's RW POs; V00021 is Richard Wolf GmbH.
    vendorCodes: list(env.RW_VENDOR_CODES, 'V00276,V00021'),
    // RW-Equipment (281) and RW-Accessories&Spares (282).
    itemGroups: list(env.RW_ITEM_GROUPS, '281,282').map(Number),
    grpoSeries: env.GRPO_SERIES ? Number(env.GRPO_SERIES) : null,
    deliverySeries: env.DELIVERY_SERIES ? Number(env.DELIVERY_SERIES) : null,
    // Warehouse the Link stock screen starts on.
    linkWarehouse: env.LINK_WAREHOUSE ?? 'STK-WH',
    postAsDraft: mode === 'draft',
    // Characters a keyboard-wedge scanner sends in place of the GS separator, e.g. "~".
    gsAliases: list(env.GS_ALIASES, ''),
    itemCacheMinutes: Number(env.ITEM_CACHE_MINUTES ?? 30),
    port: Number(env.PORT ?? 8443),
    host: env.HOST ?? '0.0.0.0',
    tls,
  };
}
