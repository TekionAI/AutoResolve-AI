// Task #61: what a scanned code means on the Receiving page.
//   AR-IN:<delivery id>        a delivery's own label (one exact delivery)
//   <part number>              e.g. DEMO-BRK-PAD (QR or Code 128 on the box)
//   <part number>*<quantity>   e.g. DEMO-BRK-PAD*4 (box of 4); "|" works too
// Pure functions, so the same rules hold for camera, USB scanner and typing.

export const outstandingOf = (item) =>
  Math.max(
    0,
    Number(item.orderedQuantity || 0) -
      Number(item.receivedQuantity || 0) -
      Number(item.damagedQuantity || 0)
  );

export const parseScan = (raw) => {
  const text = String(raw || '').trim();
  if (!text) return null;

  const delivery = text.match(/^AR-IN:([a-f0-9]{24})$/i);
  if (delivery) return { kind: 'delivery', id: delivery[1].toLowerCase(), text };

  const withQuantity = text.match(/^(.+?)\s*[*|]\s*(\d{1,4})$/);
  if (withQuantity) {
    return {
      kind: 'part',
      partNumber: withQuantity[1].trim().toUpperCase(),
      quantity: Number(withQuantity[2]),
      text,
    };
  }

  return { kind: 'part', partNumber: text.toUpperCase(), quantity: null, text };
};

const expectedTime = (item) =>
  item.expectedAt ? new Date(item.expectedAt).getTime() : Number.MAX_SAFE_INTEGER;

// Finds the delivery a scan belongs to. Several deliveries of one part:
// the one expected first (it is most likely the box in hand).
// Returns { item, quantity, others, note } or { error }.
export const matchScan = (scan, items) => {
  if (!scan) return { error: 'Nothing was scanned' };
  const open = (items || []).filter((item) => outstandingOf(item) > 0);

  let candidates;
  if (scan.kind === 'delivery') {
    candidates = open.filter((item) => String(item._id).toLowerCase() === scan.id);
    if (!candidates.length) return { error: 'This delivery is not expected any more (already received?)' };
  } else {
    candidates = open
      .filter((item) => String(item.part?.partNumber || '').toUpperCase() === scan.partNumber)
      .sort((a, b) => expectedTime(a) - expectedTime(b));
    if (!candidates.length) return { error: `No delivery of ${scan.partNumber} is expected` };
  }

  const item = candidates[0];
  const outstanding = outstandingOf(item);
  const wanted = scan.quantity || outstanding;
  const quantity = Math.min(wanted, outstanding);

  return {
    item,
    quantity,
    others: candidates.length - 1,
    note:
      wanted > outstanding
        ? `The label says ${wanted}, but only ${outstanding} are still expected on this delivery`
        : null,
  };
};
