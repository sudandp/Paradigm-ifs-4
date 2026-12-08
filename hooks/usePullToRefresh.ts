import { useEffect, useRef } from 'react';

/**
 * Lets a page handle pull-to-refresh itself (MobileLayout, native app).
 *
 *   usePullToRefresh(() => fetchData(true, true));
 *
 * When the visible page has registered a handler, pulling down calls it and the page keeps
 * its state (selected month, filters, scroll position). Pages that don't register one are
 * re-mounted instead, which reloads them but resets that state.
 */

type Handler = () => unknown | Promise<unknown>;

// Most recently mounted page wins (the visible one).
const handlers: { current: Handler }[] = [];

/** Used by MobileLayout: the visible page's refresh handler, if it registered one. */
export function getPullToRefreshHandler(): Handler | null {
  const top = handlers[handlers.length - 1];
  return top ? top.current : null;
}

export function usePullToRefresh(handler: Handler): void {
  const ref = useRef<{ current: Handler }>({ current: handler });
  ref.current.current = handler;
  useEffect(() => {
    const entry = ref.current;
    handlers.push(entry);
    return () => {
      const i = handlers.lastIndexOf(entry);
      if (i !== -1) handlers.splice(i, 1);
    };
  }, []);
}
