import http from 'node:http';
import { getConfig } from './config/env.js';
import { handler } from './handlers/apiHandler.js';
import { logger } from './utils/logger.js';

/**
 * Local development HTTP server that invokes the exact AWS Lambda `handler(event)`
 * using API Gateway HTTP API v2 event formatting.
 */
export function createLocalServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString('utf8');

    const queryStringParameters = {};
    for (const [k, v] of url.searchParams.entries()) {
      queryStringParameters[k] = v;
    }

    const event = {
      version: '2.0',
      rawPath: url.pathname,
      queryStringParameters,
      headers: req.headers,
      body,
      isBase64Encoded: false,
      requestContext: {
        http: {
          method: req.method,
          path: url.pathname,
          sourceIp: req.socket?.remoteAddress || '127.0.0.1'
        }
      }
    };

    const result = await handler(event);
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
  });
}

// Start server when executed directly
if (process.argv[1] && process.argv[1].endsWith('localServer.js')) {
  const cfg = getConfig();
  const server = createLocalServer();
  server.listen(cfg.port, () => {
    logger.info(`Blanket Run API server listening on http://localhost:${cfg.port}`, {
      appMode: cfg.appMode,
      dbAdapter: cfg.dbAdapter,
      awsRegion: cfg.dbAdapter === 'aws' ? cfg.awsRegion : undefined,
      tableName: cfg.dbAdapter === 'aws' ? cfg.tableName : undefined,
      localDbPath: cfg.dbAdapter === 'local' ? cfg.localDbPath : undefined
    });
  });
}
