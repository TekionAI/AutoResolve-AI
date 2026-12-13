// Mobile tables: below 768px a <table class="rtable"> shows each row as a
// stacked card (see .rtable in index.css). Each cell needs its column name
// as data-label for that; this copies it from the header row, so pages only
// add the class. Cells that span several columns take the first one's name.
const labelTable = (table) => {
  const headers = [...table.querySelectorAll('thead th')].flatMap((th) =>
    Array(th.colSpan || 1).fill((th.textContent || '').trim())
  );
  if (!headers.length) return;
  for (const row of table.querySelectorAll('tbody tr')) {
    let column = 0;
    for (const cell of row.children) {
      const label = headers[column] ?? '';
      if (cell.getAttribute('data-label') !== label) cell.setAttribute('data-label', label);
      column += cell.colSpan || 1;
    }
  }
};

export function startTableLabels(root = document.body) {
  if (typeof MutationObserver === 'undefined' || !root) return () => {};
  let queued = false;
  const run = () => {
    queued = false;
    root.querySelectorAll('table.rtable').forEach(labelTable);
  };
  const observer = new MutationObserver(() => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(run);
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  run();
  return () => observer.disconnect();
}
