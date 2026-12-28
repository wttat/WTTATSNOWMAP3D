import { useEffect } from 'react';
import { useSkiMapStore } from '../store/useSkiMapStore';

const NOTICE_MS = 7000;

/** One short message on top of the map, such as why a resort did not open. Tap to close. */
export function AppNoticeToast() {
  const notice = useSkiMapStore((s) => s.notice);
  const dismissNotice = useSkiMapStore((s) => s.dismissNotice);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => dismissNotice(notice.nonce), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice, dismissNotice]);

  if (!notice) return null;
  return (
    <button
      type="button"
      className={`app-notice is-${notice.tone}`}
      role="status"
      aria-live="polite"
      onClick={() => dismissNotice(notice.nonce)}
    >
      {notice.text}
    </button>
  );
}
