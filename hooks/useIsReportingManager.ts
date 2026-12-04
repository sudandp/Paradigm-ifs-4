import { useEffect, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { api } from '../services/api';
import { isAdmin } from '../utils/auth';

/**
 * Whether the current user may open the "My Team" area.
 *
 * Policy (requested): the My Team page is for admins and reporting managers
 * only — NOT for individual contributors. So:
 *   - Admins / management / developer  -> always allowed.
 *   - Everyone else                    -> allowed only if at least one person
 *                                         reports to them (L1/L2/L3 chain).
 *
 * A manager-labelled role (e.g. site_manager) with zero reportees is therefore
 * treated as an individual and denied.
 *
 * Mirrors the reporting-manager check already used in AttendanceDashboard
 * (api.getTeamMembers returns the viewer's reporting chain).
 */

type ManagerState = { loading: boolean; isManager: boolean };

// Per-user cache so the route guard and the sidebars don't each hit the API.
const cache = new Map<string, boolean>();
const inflight = new Map<string, Promise<boolean>>();

const alwaysManager = (role?: string | null, roleId?: string | null) =>
  isAdmin(role) || isAdmin(roleId) ||
  ['management', 'developer'].includes((role || '').toLowerCase());

const resolveIsManager = (userId: string): Promise<boolean> => {
  if (inflight.has(userId)) return inflight.get(userId)!;
  const p = api
    .getTeamMembers(userId)
    .then(team => {
      const result = Array.isArray(team) && team.length > 0;
      cache.set(userId, result);
      return result;
    })
    .catch(() => {
      // On failure, fail closed (treat as individual) without caching,
      // so a later successful check can still grant access.
      return false;
    })
    .finally(() => {
      inflight.delete(userId);
    });
  inflight.set(userId, p);
  return p;
};

export function useIsReportingManager(): ManagerState {
  const { user } = useAuthStore();
  const [state, setState] = useState<ManagerState>(() => {
    if (user && alwaysManager(user.role, (user as any).roleId)) {
      return { loading: false, isManager: true };
    }
    if (user && cache.has(user.id)) {
      return { loading: false, isManager: cache.get(user.id)! };
    }
    return { loading: true, isManager: false };
  });

  useEffect(() => {
    let cancelled = false;

    if (!user) {
      setState({ loading: false, isManager: false });
      return;
    }

    if (alwaysManager(user.role, (user as any).roleId)) {
      setState({ loading: false, isManager: true });
      return;
    }

    if (cache.has(user.id)) {
      setState({ loading: false, isManager: cache.get(user.id)! });
      return;
    }

    setState({ loading: true, isManager: false });
    resolveIsManager(user.id).then(result => {
      if (!cancelled) setState({ loading: false, isManager: result });
    });

    return () => {
      cancelled = true;
    };
  }, [user]);

  return state;
}
