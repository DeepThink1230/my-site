export function slideCodeIntoNav(overlay: HTMLElement, navigation: HTMLElement) {
  const track = overlay.querySelector<HTMLElement>('.intro-nav-track');
  const rows = Array.from(overlay.querySelectorAll<HTMLElement>('.intro-flow-row:not(.red)'));
  if (!track || !rows.length) return;

  const destination = navigation.getBoundingClientRect();
  const center = destination.top + destination.height / 2;
  const { source, bounds } = rows.map(source => ({ source, bounds: source.getBoundingClientRect() }))
    .reduce((best, candidate) =>
      Math.abs(candidate.bounds.top + candidate.bounds.height / 2 - center) <
      Math.abs(best.bounds.top + best.bounds.height / 2 - center) ? candidate : best
    );

  const originalStream = source.querySelector('.intro-flow-strip')?.getAnimations()[0];
  const row = source.cloneNode(true) as HTMLElement;
  track.append(row);
  track.hidden = false;
  const stream = row.querySelector('.intro-flow-strip')?.getAnimations()[0];
  if (stream && originalStream?.currentTime != null) stream.currentTime = originalStream.currentTime;
  source.dataset.handoffSource = '';
  navigation.dataset.introArriving = '';

  track.animate([
    {
      left: `${bounds.left}px`, top: `${bounds.top}px`,
      width: `${bounds.width}px`, height: `${bounds.height}px`,
      borderRadius: '2px', borderColor: 'transparent', opacity: 0.74, offset: 0,
    },
    {
      left: `${destination.left}px`, top: `${destination.top}px`,
      width: `${destination.width}px`, height: `${destination.height}px`,
      borderRadius: '999px', borderColor: '#89eddfaa', opacity: 0.94, offset: 0.62,
    },
    {
      left: `${destination.left}px`, top: `${destination.top}px`,
      width: `${destination.width}px`, height: `${destination.height}px`,
      borderRadius: '999px', borderColor: '#89eddf44', opacity: 0, offset: 1,
    },
  ], { duration: 1150, easing: 'cubic-bezier(0.24, 0.73, 0.27, 1)', fill: 'both' });
}
