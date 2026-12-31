// BetBuddies public record page: the Share button, and times in the visitor's
// own time zone. The page works without it.
document.querySelectorAll('time[data-local]').forEach((el) => {
  const at = new Date(el.getAttribute('datetime'));
  if (!Number.isNaN(at.getTime())) el.textContent = at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
});

(() => {
  const button = document.querySelector('[data-share]');
  if (!button) return;
  const label = button.querySelector('[data-share-label]');
  const url = button.dataset.share;
  const say = (text) => {
    label.textContent = text;
    clearTimeout(say.timer);
    say.timer = setTimeout(() => { label.textContent = 'Share'; }, 2200);
  };
  button.hidden = false;
  button.addEventListener('click', async () => {
    // Phones get the system share sheet; everything else copies the link.
    if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: document.title, url }); } catch { /* closed without sharing */ }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      say('Link copied');
    } catch {
      window.prompt('Copy this link:', url);
    }
  });
})();
