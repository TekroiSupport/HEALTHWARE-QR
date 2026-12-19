import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decode, DecodeError, gtinCheckDigitOk, gs1Date, GS } from '../lib/decode.js';
import { labels } from './fixtures.js';

test('decodes the telescope GS1 label as a scanner sends it', () => {
  const d = decode(labels.telescopeGs1);
  assert.equal(d.format, 'gs1');
  assert.equal(d.gtin, '04055207019832');
  assert.equal(d.gtin13, '4055207019832');
  assert.equal(d.manufactureDate, '2026-07-03');
  assert.equal(d.serial, '1101190502');
  assert.equal(d.batch, null);
  assert.equal(d.expiryDate, null);
});

test('decodes the printed form typed by hand', () => {
  const d = decode(labels.telescopeGs1Printed);
  assert.equal(d.gtin, '04055207019832');
  assert.equal(d.serial, '1101190502');
  assert.equal(d.manufactureDate, '2026-07-03');
});

test('decodes batch and expiry with a GS separator after the batch', () => {
  const d = decode(`0104055207019832112601311728013110LOT42${GS}`);
  assert.equal(d.batch, 'LOT42');
  assert.equal(d.manufactureDate, '2026-01-31');
  assert.equal(d.expiryDate, '2028-01-31');
});

test('expiry day 00 means the last day of the month', () => {
  assert.equal(gs1Date('280200'), '2028-02-29');
});

test('rejects a GTIN with a wrong check digit', () => {
  assert.throws(() => decode('010405520701983311260703211101190502'), DecodeError);
  assert.equal(gtinCheckDigitOk('04055207019832'), true);
  assert.equal(gtinCheckDigitOk('4055207000007'), true);
  assert.equal(gtinCheckDigitOk('4055207000014'), true);
  assert.equal(gtinCheckDigitOk('4055207000021'), true);
  assert.equal(gtinCheckDigitOk('4055207000038'), true);
});

test('rejects a code with both batch and serial', () => {
  assert.throws(() => decode(`010405520701983210ABC${GS}21XYZ`), /both a batch/);
});

test('decodes the non-medical part-number code with its envelope', () => {
  const d = decode(labels.cleanboard);
  assert.deepEqual([d.format, d.partNumber, d.serial], ['rw-part', '103823', '123456789']);
});

test('decodes the printed part-number code', () => {
  const d = decode(labels.cleanboardPrinted);
  assert.deepEqual([d.format, d.partNumber, d.serial], ['rw-part', '103823', '123456789']);
});

test('a part-number code without separators gives candidate splits', () => {
  const d = decode(labels.cleanboardNoSeparators);
  assert.equal(d.format, 'rw-part-ambiguous');
  assert.ok(d.candidates.some((c) => c.partNumber === '103823' && c.serial === '123456789'));
});

test('a configured stand-in character is read as GS', () => {
  const d = decode('0104055207019832112607031728013110LOT42~', { gsAliases: ['~'] });
  assert.equal(d.batch, 'LOT42');
});

test('1D barcodes are returned as plain text', () => {
  assert.deepEqual(decode('8686414'), { format: 'plain', raw: '8686414', text: '8686414' });
  assert.equal(decode('1101190502\n').text, '1101190502');
});

test('empty scan is an error', () => {
  assert.throws(() => decode('   '), /Nothing was scanned/);
});
