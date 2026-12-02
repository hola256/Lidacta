import {
  handleV2Companies,
  type HttpHandlerRequest,
  type HttpHandlerResponse,
} from '../_db/httpHandlers';

export const maxDuration = 30;

export default async function handler(
  req: HttpHandlerRequest,
  res: HttpHandlerResponse
) {
  return handleV2Companies(req, res);
}
