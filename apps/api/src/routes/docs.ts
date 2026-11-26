import { Router } from 'express';
import swaggerUi from 'swagger-ui-express';

import { generateOpenApiDocument } from '../openapi/document.js';

/**
 * Documentation routes.
 *
 * `/openapi.json` is the machine-readable contract; `/docs` is the interactive
 * explorer. Both are unauthenticated: they reveal the API's shape, not its
 * data, and a reviewer or a client generator needs them without a session. They
 * are mounted only when the caller enables them (see `createApp`), so a
 * production deployment can turn them off with one flag.
 */
export function createDocsRouter(baseUrl: string): Router {
  const router = Router();

  router.get('/openapi.json', (_req, res) => {
    res.status(200).json(generateOpenApiDocument(baseUrl));
  });

  router.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      swaggerOptions: {
        // Load the document from this same router, so the UI and the document
        // can never point at different versions.
        url: 'openapi.json',
        persistAuthorization: true,
      },
      customSiteTitle: 'FixFlow API',
    }),
  );

  return router;
}
