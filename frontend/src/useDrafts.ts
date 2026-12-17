import { useState } from 'react';

export function useDrafts(scope: string) {
  const [warning, setWarning] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string | null>>({});
  function read(id: string) {
    if (id in drafts) return drafts[id];
    try { return sessionStorage.getItem(`haoli:${scope}:${id}`); }
    catch { return null; }
  }
  function write(id: string, value: string | null) {
    const key = `haoli:${scope}:${id}`;
    setDrafts(previous => ({ ...previous, [id]: value }));
    try {
      if (value === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, value);
    } catch { setWarning(true); }
  }
  return { read, write, warning };
}
