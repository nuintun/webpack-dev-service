/**
 * @module middleware
 */

import { Middleware } from 'koa';
import { Service } from './Service';
import { decodeURI } from './utils/http';
import { getPaths } from './utils/paths';
import { UnionStats } from '/server/interface';
import { Context, FileService } from './interface';

function getStats(context: Context) {
  if (context.stats != null) {
    return context.stats;
  }

  return new Promise<UnionStats>(resolve => {
    context.callbacks.push(resolve);
  });
}

function createServices(context: Context, paths: ReturnType<typeof getPaths>): FileService[] {
  const { options } = context;
  const services: FileService[] = [];

  for (const [outputPath, publicPath] of paths) {
    services.push([publicPath, new Service(outputPath, publicPath, options)]);
  }

  services.sort(([left], [right]) => right.length - left.length);

  return services;
}

function createFileServicesGetter(context: Context, stats: UnionStats): () => FileService[] {
  let paths = getPaths(stats);
  let services = createServices(context, paths);

  return () => {
    const { stats } = context;

    if (stats != null) {
      const nextPaths = getPaths(stats);

      if (
        paths.length !== nextPaths.length ||
        nextPaths.some(([nextOutputPath, nextPublicPath], index) => {
          const [currentOutputPath, currentPublicPath] = paths[index];

          return (
            nextOutputPath !== currentOutputPath ||
            nextPublicPath !== currentPublicPath
          );
        })
      ) {
        paths = nextPaths;
        services = createServices(context, paths);
      }
    }

    return services;
  };
}

export async function middleware(context: Context): Promise<Middleware> {
  const stats = await getStats(context);
  const getServices = createFileServicesGetter(context, stats);

  return async (ctx, next) => {
    const { request } = ctx;
    const services = getServices();
    const pathname = decodeURI(request.path);

    // Pathname decode failed or includes null byte(s).
    if (pathname === -1 || pathname.includes('\\0')) {
      return ctx.throw(400);
    }

    // Get request method.
    const { method } = request;

    // Only support GET and HEAD (405).
    if (method === 'GET' || method === 'HEAD') {
      // Try to respond.
      for (const [, service] of services) {
        if (await service.respond(ctx, pathname)) {
          return;
        }
      }
    }

    // Not respond.
    await next();
  };
}
