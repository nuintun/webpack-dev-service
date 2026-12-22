/**
 * @module middleware
 */

import { Middleware } from 'koa';
import { Service } from './Service';
import { decodeURI } from './utils/http';
import { getPaths } from './utils/paths';
import { UnionStats } from '/server/interface';
import { Context, FileService } from './interface';

type FileServices = {
  services: FileService[];
  paths: ReturnType<typeof getPaths>;
};

function getStats(context: Context): Promise<UnionStats> {
  const { stats } = context;

  if (stats != null) {
    return Promise.resolve(stats);
  }

  return new Promise(resolve => {
    const ready = (): void => {
      const { stats } = context;

      if (stats != null) {
        resolve(stats);
      } else {
        context.callbacks.push(ready);
      }
    };

    context.callbacks.push(ready);
  });
}

function getFileServices(context: Context, stats: UnionStats): FileServices {
  const { options } = context;
  const paths = getPaths(stats);
  const services: FileService[] = [];

  // Get the file services.
  for (const [outputPath, publicPath] of paths) {
    services.push([publicPath, new Service(outputPath, publicPath, options)]);
  }

  // Sort by public path specificity.
  services.sort(([left], [right]) => right.length - left.length);

  // Return file services.
  return {
    paths,
    services
  };
}

export async function middleware(context: Context): Promise<Middleware> {
  // Get the file services.
  const stats = await getStats(context);
  let fileServices = getFileServices(context, stats);

  // Middleware.
  return async (ctx, next) => {
    const stats = await getStats(context);
    const paths = getPaths(stats);

    if (
      paths.length !== fileServices.paths.length ||
      paths.some(([outputPath, publicPath], index) => {
        const currentPath = fileServices.paths[index];
        const [currentOutputPath, currentPublicPath] = currentPath ?? [];

        return outputPath !== currentOutputPath || publicPath !== currentPublicPath;
      })
    ) {
      fileServices = getFileServices(context, stats);
    }

    const { request } = ctx;
    const pathname = decodeURI(request.path);

    // Pathname decode failed or includes null byte(s).
    if (pathname === -1 || pathname.includes('\0')) {
      return ctx.throw(400);
    }

    // Get request method.
    const { method } = request;

    // Only support GET and HEAD (405).
    if (method === 'GET' || method === 'HEAD') {
      // Try to respond.
      for (const [, service] of fileServices.services) {
        if (await service.respond(ctx, pathname)) {
          return;
        }
      }
    }

    // Not respond.
    await next();
  };
}
