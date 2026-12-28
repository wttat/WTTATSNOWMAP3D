import { useEffect, useState } from 'react';
import { isKnownOffline } from './bridge/network';

/** False only while the browser reports no network; a connection that carries no data still reads true. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => !isKnownOffline());
  useEffect(() => {
    const update = () => setOnline(!isKnownOffline());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}
