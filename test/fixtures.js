// Test and demo data taken from HEALTHWARE's SAP on 19 Dec 2026 (items in groups 281/282).
// PO 1249 is a real open Richard Wolf PO. PO 9001 is made up for the demo, to show a
// serial item with a GS1 label, a non-medical item and a batch item together.

const item = (itemCode, itemName, partNumber, barcode, tracking) => ({
  ItemCode: itemCode,
  ItemName: itemName,
  SupplierCatalogNo: partNumber,
  BarCode: barcode,
  ManageSerialNumbers: tracking === 'serial' ? 'tYES' : 'tNO',
  ManageBatchNumbers: tracking === 'batch' ? 'tYES' : 'tNO',
  Valid: 'tYES',
  ItemsGroupCode: 282,
  ItemBarCodeCollection: barcode ? [{ AbsEntry: 1, UoMEntry: -1, Barcode: barcode }] : [],
});

export const slItems = [
  item('HWPL20420', 'MARYLAND DISSECTOR-INSERT Ø 5MM', '8393.281', 'Accessory', 'serial'),
  item('HWPL21294', 'ATRAUMAT.GRASP.FORCEPS MONO Ø 5MM BNDL', '83921817', 'RW-Accessories&Spares', 'none'),
  item('HWPL22174', 'UNIVERSAL-FORCEPS-INSERT Ø 5MM', '8393481', 'RW-Accessories&Spares', 'none'),
  item('HWPL21859', 'KLEPPINGER GRASP. FORCEPS INSERT Ø 5MM', '8393714', 'RW-Accessories&Spares', 'none'),
  item('HWPL22233', 'VERES CANNULA Ø 2.1MM WL 80MM', '830208', 'RW-Accessories&Spares', 'none'),
  item('HWPL20432', 'MARYLAND DISSECTOR-INSERT Ø 5.5MM', '83930032', 'Accessory', 'serial'),
  item('HWPL22435', 'CUTTING ELECTRODE MONO 24FR 12/30°', '86782435', 'RW-Accessories&Spares', 'serial'),
  item('HWPL20423', 'GRASP. FORCEPS INSERT Ø 5MM', '8393.181', 'Accessory', 'serial'),
  item('HWPL21930', 'NEEDLE HOLDER HANDLE AXIAL', '8393941', 'RW-Accessories&Spares', 'none'),
  item('HWPL22928', 'NEEDLE HOLDER HANDLE AXIAL', 'D8393.941', 'RW-Accessories&Spares', 'batch'),
  item('HWPL20696', 'TELESCOPE 0° Ø 1.9MM WL 178MM', '8686.414', 'Telescope Lap', 'serial'),
  item('HWPL21350', 'MINI CLEANBOARD USB', '103823', 'RW-Accessories&Spares', 'none'),
  item('HWPL20358', 'MINI CLEANBOARD USB', '103824', 'Accessory', 'serial'),
  item('HWPL22934', 'ADAPTER', 'D7305782', 'RW-Accessories&Spares', 'batch'),
  item('HWPL22938', 'ADAPTER', 'D7305782', 'RW-Accessories&Spares', 'none'),
  item('HWPL20421', 'SHEATH TUBE INSULATED Ø 5MM SL 330MM', '8393933', 'Accessory', 'serial'),
  item('HWPL20428', 'HANDLE PISTOL SHAPED MONO', '83930073', 'Accessory', 'serial'),
];

const line = (LineNum, ItemCode, ItemDescription, RemainingOpenQuantity, WarehouseCode = 'STK-WH') =>
  ({ LineNum, ItemCode, ItemDescription, RemainingOpenQuantity, Quantity: RemainingOpenQuantity, WarehouseCode, LineStatus: 'bost_Open' });

export const slPurchaseOrders = [
  {
    DocEntry: 15388, DocNum: 1249, DocDate: '2026-12-18T00:00:00Z', CardCode: 'V00276', CardName: 'Richard Wolf India Private Limited', NumAtCard: null, DocumentStatus: 'bost_Open',
    DocumentLines: [
      line(0, 'HWPL20420', 'MARYLAND DISSECTOR-INSERT Ø 5MM', 8),
      line(1, 'HWPL21294', 'ATRAUMAT.GRASP.FORCEPS MONO Ø 5MM BNDL', 4),
      line(2, 'HWPL22174', 'UNIVERSAL-FORCEPS-INSERT Ø 5MM', 4),
      line(3, 'HWPL21859', 'KLEPPINGER GRASP. FORCEPS INSERT Ø 5MM', 2),
      line(4, 'HWPL22233', 'VERES CANNULA Ø 2.1MM WL 80MM', 2),
      line(5, 'HWPL20432', 'MARYLAND DISSECTOR-INSERT Ø 5.5MM', 1),
      line(11, 'HWPL22435', 'CUTTING ELECTRODE MONO 24FR 12/30°', 4),
      line(15, 'HWPL20423', 'GRASP. FORCEPS INSERT Ø 5MM', 1),
      line(17, 'HWPL21930', 'NEEDLE HOLDER HANDLE AXIAL', 1),
    ],
  },
  {
    DocEntry: 99001, DocNum: 9001, DocDate: '2026-12-19T00:00:00Z', CardCode: 'V00276', CardName: 'Richard Wolf India Private Limited', NumAtCard: 'DEMO', DocumentStatus: 'bost_Open',
    DocumentLines: [
      line(0, 'HWPL20696', 'TELESCOPE 0° Ø 1.9MM WL 178MM', 2),
      line(1, 'HWPL21350', 'MINI CLEANBOARD USB', 1),
      line(2, 'HWPL22934', 'ADAPTER', 5),
      line(3, 'HWPL20696', 'TELESCOPE 0° Ø 1.9MM WL 178MM', 1, 'DEMO-HYD'),
    ],
  },
  {
    DocEntry: 15001, DocNum: 1100, DocDate: '2026-06-01T00:00:00Z', CardCode: 'V00999', CardName: 'Another vendor', NumAtCard: null, DocumentStatus: 'bost_Open',
    DocumentLines: [line(0, 'HWPL21294', 'ATRAUMAT.GRASP.FORCEPS MONO Ø 5MM BNDL', 1)],
  },
];

// SO 1668 is a real open sales order (International Hospitals Limited) with RW lines.
// SO 9101 is made up for the demo: the telescope, an adapter batch, a non-medical item and
// one line that is not an RW item.
export const slSalesOrders = [
  {
    DocEntry: 37706, DocNum: 1668, DocDate: '2026-12-09T00:00:00Z', CardCode: 'C07747', CardName: 'International Hospitals Limited', NumAtCard: null, DocumentStatus: 'bost_Open',
    DocumentLines: [
      line(0, 'HWPL20421', 'SHEATH TUBE INSULATED Ø 5MM SL 330MM', 4),
      line(1, 'HWPL20428', 'HANDLE PISTOL SHAPED MONO', 4),
      line(2, 'HWPL20420', 'MARYLAND DISSECTOR-INSERT Ø 5MM', 4),
      line(3, 'HWPL21294', 'ATRAUMAT.GRASP.FORCEPS MONO Ø 5MM BNDL', 4),
    ],
  },
  {
    DocEntry: 99101, DocNum: 9101, DocDate: '2026-12-19T00:00:00Z', CardCode: 'C07563', CardName: 'Demo Hospital (made up)', NumAtCard: 'DEMO', DocumentStatus: 'bost_Open',
    DocumentLines: [
      line(0, 'HWPL20696', 'TELESCOPE 0° Ø 1.9MM WL 178MM', 1),
      line(1, 'HWPL22934', 'ADAPTER', 2),
      line(2, 'HWPL21350', 'MINI CLEANBOARD USB', 1),
      line(3, 'SRV-INSTALL', 'Installation and training (not an RW item)', 1),
    ],
  },
];

// Serials HEALTHWARE's SAP already holds. 1101190502 is the telescope on RW's example label
// (received 24 Oct 2026); 34, 39 and 4-3 are real HWPL20421 serials, not RW label serials.
// WhsCode and InStock stand in for SAP's serial stock table (OSRQ); 2-0 has left stock.
const serial = (DocEntry, ItemCode, SerialNumber, WhsCode, AdmissionDate, InStock = true) =>
  ({ DocEntry, ItemCode, SerialNumber, MfrSerialNo: '', AdmissionDate: `${AdmissionDate}T00:00:00Z`, ManufactureDate: null, WhsCode, InStock });
export const slSerials = [
  serial(9001, 'HWPL20696', '1101190502', 'STK-WH', '2026-10-24'),
  serial(9011, 'HWPL20421', '34', 'STK-WH', '2026-12-17'),
  serial(9012, 'HWPL20421', '39', 'STK-WH', '2026-12-17'),
  serial(9013, 'HWPL20421', '4-3', 'STK-WH', '2026-12-17'),
  serial(9014, 'HWPL20421', '2-0', 'EQ-Spare', '2025-03-02', false),
  serial(9021, 'HWPL20428', '1625481-1', 'STK-WH', '2026-11-02'),
  serial(9022, 'HWPL20428', '9', 'STK-WH', '2026-11-05'),
];

export const slWarehouses = [
  { WarehouseCode: 'EQ-Spare', WarehouseName: 'Equipment Spares WH' },
  { WarehouseCode: 'HO - HYD', WarehouseName: 'HO Warehouse' },
  { WarehouseCode: 'STK-WH', WarehouseName: 'STOCK Warehouse' },
];

export const slBatches = [{ ItemCode: 'HWPL22934', Batch: 'B2026-11' }];

// The two labels RW sent as examples, as a scanner returns them.
export const labels = {
  telescopeGs1: ']d2010405520701983211260703211101190502',
  telescopeGs1Printed: '(01)04055207019832(11)260703(21)1101190502',
  telescopeGs1NewSerial: '010405520701983211260703211101190777',
  // GTIN 04055207000007 (RW's example item 00000), expired 31 Jan 2025, batch B2024-01
  expiredBatch: '010405520700000717250131' + '10B2024-01',
  cleanboard: '[)>\x1e06\x1dP103823\x1dS123456789\x1e\x04',
  cleanboardPrinted: '(P)103823(S)123456789',
  cleanboardNoSeparators: '[)>06P103823S123456789',
};
