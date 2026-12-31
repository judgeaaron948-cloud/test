// Slip pages print times in UTC; this shows them in the visitor's own time zone.
for (const node of document.querySelectorAll('time[data-local]')) {
  const at = new Date(node.getAttribute('datetime'));
  if (!Number.isNaN(at.getTime())) {
    node.textContent = at.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
}
