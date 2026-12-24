import {
  handleV2Auth,
  handleV2Companies,
  handleV2Consents,
  handleV2CronStage5Followups,
  handleV2Invitations,
  handleV2Mentorships,
  handleV2Stage5Followups,
  handleV2Users,
  type HttpHandlerRequest,
  type HttpHandlerResponse,
} from './_db/httpHandlers.js';
import type { DbQueryExecutor } from './_db/types.js';

export const maxDuration = 30;

export type V2RouteName =
  | 'auth'
  | 'companies'
  | 'users'
  | 'invitations'
  | 'consents'
  | 'mentorships'
  | 'stage5-followups'
  | 'cron-stage5-followups';

const VALID_V2_ROUTES = new Set<string>([
  'auth',
  'companies',
  'users',
  'invitations',
  'consents',
  'mentorships',
  'stage5-followups',
  'cron-stage5-followups',
]);

export function resolveV2RouteName(req: HttpHandlerRequest): V2RouteName | null {
  const queryRouteRaw = req.query?.__v2Route;
  const queryRoute = Array.isArray(queryRouteRaw)
    ? queryRouteRaw[0]
    : queryRouteRaw;

  if (queryRoute && VALID_V2_ROUTES.has(queryRoute)) {
    return queryRoute as V2RouteName;
  }

  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const paramRoute = parsed.searchParams.get('__v2Route');
      if (paramRoute && VALID_V2_ROUTES.has(paramRoute)) {
        return paramRoute as V2RouteName;
      }
      const match = parsed.pathname.match(/\/api\/v2\/([^/?#]+)/);
      if (match && VALID_V2_ROUTES.has(match[1])) {
        return match[1] as V2RouteName;
      }
    } catch {
      return null;
    }
  }

  return null;
}

export async function routeV2Request(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse,
  dbOverride?: DbQueryExecutor,
  now?: Date
): Promise<void> {
  const route = resolveV2RouteName(req);

  switch (route) {
    case 'auth':
      return handleV2Auth(req, res, dbOverride, now);
    case 'companies':
      return handleV2Companies(req, res, dbOverride, now);
    case 'users':
      return handleV2Users(req, res, dbOverride, now);
    case 'invitations':
      return handleV2Invitations(req, res, dbOverride, now);
    case 'consents':
      return handleV2Consents(req, res, dbOverride, now);
    case 'mentorships':
      return handleV2Mentorships(req, res, dbOverride, now);
    case 'stage5-followups':
      return handleV2Stage5Followups(req, res, dbOverride, now);
    case 'cron-stage5-followups':
      return handleV2CronStage5Followups(req, res, dbOverride, now);
    default:
      res.status(404).json({
        success: false,
        error: 'V2_ROUTE_NOT_FOUND',
        message: 'Ruta v2 no encontrada.',
      });
  }
}

export default async function handler(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse
) {
  return routeV2Request(req, res);
}
