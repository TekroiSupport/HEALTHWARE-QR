// Minimal SAP Business One Service Layer client (OData v4 style URLs under /b1s/v1).
// Each instance holds one SAP login session (B1SESSION / ROUTEID cookies).

export class ServiceLayerError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ServiceLayerError';
    this.status = status;
    this.code = code;
  }
}

const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

const head = (r) => ({
  docEntry: r.DocEntry,
  docNum: r.DocNum,
  docDate: r.DocDate?.slice(0, 10) ?? null,
  cardCode: r.CardCode,
  cardName: r.CardName,
  ref: r.NumAtCard ?? null,
});

export class ServiceLayer {
  constructor({ baseUrl, companyDb, fetchImpl = fetch }) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.companyDb = companyDb;
    this.fetch = fetchImpl;
    this.cookies = '';
    this.userName = null;
  }

  async request(method, path, { body, headers = {} } = {}) {
    const res = await this.fetch(`${this.baseUrl}/${path.replace(/^\//, '')}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(this.cookies ? { Cookie: this.cookies } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    if (!res.ok) {
      const err = json?.error;
      const msg = err?.message?.value ?? err?.message ?? text ?? res.statusText;
      throw new ServiceLayerError(String(msg).trim() || `Service Layer error ${res.status}`, res.status, err?.code);
    }
    return { res, json };
  }

  async login(userName, password) {
    const { res } = await this.request('POST', 'Login', {
      body: { CompanyDB: this.companyDb, UserName: userName, Password: password },
    });
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
    this.cookies = setCookies.map((c) => c.split(';')[0]).join('; ');
    if (!/B1SESSION=/.test(this.cookies)) throw new ServiceLayerError('Service Layer did not return a session', 500);
    this.userName = userName;
  }

  async logout() {
    if (!this.cookies) return;
    try { await this.request('POST', 'Logout'); } catch { /* session may already be gone */ }
    this.cookies = '';
  }

  // Follows odata.nextLink / @odata.nextLink until the list ends.
  async getAll(path) {
    const out = [];
    let next = path;
    while (next) {
      const { json } = await this.request('GET', next, { headers: { Prefer: 'odata.maxpagesize=500' } });
      out.push(...(json?.value ?? []));
      const link = json?.['odata.nextLink'] ?? json?.['@odata.nextLink'] ?? null;
      next = link ? link.replace(/^.*\/b1s\/v\d\//, '') : null;
    }
    return out;
  }

  async rwItems(itemGroups) {
    const filter = itemGroups.map((g) => `ItemsGroupCode eq ${Number(g)}`).join(' or ');
    const select = 'ItemCode,ItemName,SupplierCatalogNo,BarCode,ManageSerialNumbers,ManageBatchNumbers,Valid,ItemBarCodeCollection';
    const rows = await this.getAll(`Items?$select=${select}&$filter=${encodeURIComponent(filter)}`);
    return rows.map((r) => ({
      itemCode: r.ItemCode,
      itemName: r.ItemName,
      partNumber: r.SupplierCatalogNo ?? '',
      barcodes: [r.BarCode, ...(r.ItemBarCodeCollection ?? []).map((b) => b.Barcode)].filter(Boolean),
      serialManaged: r.ManageSerialNumbers === 'tYES',
      batchManaged: r.ManageBatchNumbers === 'tYES',
      active: r.Valid !== 'tNO',
    }));
  }

  async openPurchaseOrders(vendorCodes) {
    const vendors = vendorCodes.map((v) => `CardCode eq ${quote(v)}`).join(' or ');
    const filter = `DocumentStatus eq 'bost_Open' and (${vendors})`;
    const rows = await this.getAll(`PurchaseOrders?$select=DocEntry,DocNum,DocDate,CardCode,CardName,NumAtCard&$filter=${encodeURIComponent(filter)}&$orderby=DocEntry desc`);
    return rows.map(head);
  }

  // Open sales orders, newest first. q is an SO number or part of the customer name.
  async openSalesOrders(q = '', top = 50) {
    const text = String(q).trim();
    let filter = "DocumentStatus eq 'bost_Open'";
    if (/^\d+$/.test(text)) filter += ` and DocNum eq ${Number(text)}`;
    else if (text) filter += ` and contains(CardName, ${quote(text)})`;
    const { json } = await this.request('GET', `Orders?$select=DocEntry,DocNum,DocDate,CardCode,CardName,NumAtCard&$filter=${encodeURIComponent(filter)}&$orderby=DocEntry desc&$top=${Number(top)}`);
    return (json?.value ?? []).map(head);
  }

  async purchaseOrder(docEntry) {
    return this.order('PurchaseOrders', docEntry);
  }

  async salesOrder(docEntry) {
    return this.order('Orders', docEntry);
  }

  async order(entity, docEntry) {
    const { json } = await this.request('GET', `${entity}(${Number(docEntry)})?$select=DocEntry,DocNum,DocDate,CardCode,CardName,NumAtCard,DocumentStatus,DocumentLines`);
    return {
      docEntry: json.DocEntry,
      docNum: json.DocNum,
      docDate: json.DocDate?.slice(0, 10) ?? null,
      cardCode: json.CardCode,
      cardName: json.CardName,
      ref: json.NumAtCard ?? null,
      open: json.DocumentStatus === 'bost_Open',
      lines: (json.DocumentLines ?? []).map((l) => ({
        lineNum: l.LineNum,
        itemCode: l.ItemCode,
        itemName: l.ItemDescription,
        openQty: l.LineStatus === 'bost_Close' ? 0 : Number(l.RemainingOpenQuantity ?? 0),
        warehouse: l.WarehouseCode ?? null,
      })),
    };
  }

  // Serial numbers of these items that SAP already knows.
  async knownSerials(itemCode, serials) {
    if (!serials.length) return [];
    const found = [];
    for (let i = 0; i < serials.length; i += 20) {
      const chunk = serials.slice(i, i + 20);
      const filter = `ItemCode eq ${quote(itemCode)} and (${chunk.map((s) => `SerialNumber eq ${quote(s)}`).join(' or ')})`;
      const rows = await this.getAll(`SerialNumberDetails?$select=ItemCode,SerialNumber&$filter=${encodeURIComponent(filter)}`);
      found.push(...rows.map((r) => r.SerialNumber));
    }
    return found;
  }

  // Batches of this item that SAP knows (any warehouse).
  async knownBatches(itemCode, batches) {
    if (!batches.length) return [];
    const found = [];
    for (let i = 0; i < batches.length; i += 20) {
      const chunk = batches.slice(i, i + 20);
      const filter = `ItemCode eq ${quote(itemCode)} and (${chunk.map((b) => `Batch eq ${quote(b)}`).join(' or ')})`;
      const rows = await this.getAll(`BatchNumberDetails?$select=ItemCode,Batch&$filter=${encodeURIComponent(filter)}`);
      found.push(...rows.map((r) => r.Batch));
    }
    return found;
  }

  async createGoodsReceiptPo(body, { asDraft }) {
    return this.createDocument('PurchaseDeliveryNotes', 'oPurchaseDeliveryNotes', body, { asDraft });
  }

  async createDelivery(body, { asDraft }) {
    return this.createDocument('DeliveryNotes', 'oDeliveryNotes', body, { asDraft });
  }

  async createDocument(entity, objectCode, body, { asDraft }) {
    const path = asDraft ? 'Drafts' : entity;
    const payload = asDraft ? { DocObjectCode: objectCode, ...body } : body;
    const { json } = await this.request('POST', path, { body: payload });
    return { docEntry: json.DocEntry, docNum: json.DocNum, draft: asDraft };
  }
}
