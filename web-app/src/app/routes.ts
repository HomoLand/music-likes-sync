export const routes = [
  { id: 'overview', hash: '#/', label: '同步中心' },
  { id: 'review', hash: '#/review', label: '曲目复核与音质' },
  { id: 'connect', hash: '#/connect', label: '平台连接' },
  { id: 'settings', hash: '#/settings', label: '自动化与设置' },
] as const;

export type RouteId = typeof routes[number]['id'];

export function routeFromHash(rawHash: string): { route: RouteId; redirectHash?: string } {
  const cleaned = rawHash.replace(/^#\/?/, '').split('?')[0].trim().toLowerCase();
  if (!cleaned || cleaned === 'overview') {
    return { route: 'overview', redirectHash: cleaned === 'overview' ? '#/' : undefined };
  }
  if (cleaned === 'review') return { route: 'review' };
  if (cleaned === 'preview') return { route: 'review', redirectHash: '#/review' };
  if (cleaned === 'connect') return { route: 'connect' };
  if (cleaned === 'settings') return { route: 'settings' };
  if (
    cleaned === 'automation'
    || cleaned === 'advanced'
    || cleaned === 'help'
    || cleaned === 'mode'
    || cleaned === 'ai'
  ) {
    return { route: 'settings', redirectHash: '#/settings' };
  }
  return { route: 'overview', redirectHash: '#/' };
}

export function hashForRoute(route: RouteId): string {
  return routes.find((item) => item.id === route)?.hash || '#/';
}
