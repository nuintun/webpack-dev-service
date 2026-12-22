import Koa from 'koa';
import { join } from 'node:path';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import webpack from 'webpack';
import assert from 'node:assert/strict';
import { server } from '../esm/server/index.js';
import { createFsFromVolume, Volume } from 'memfs';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';

function createCompiler(root) {
  const webEntry = join(root, 'web.js');
  const nodeEntry = join(root, 'node.js');
  const webOutput = join(root, 'web-output');
  const nodeOutput = join(root, 'node-output');

  mkdirSync(root, { recursive: true });
  writeFileSync(webEntry, 'console.log("web");');
  writeFileSync(nodeEntry, 'module.exports = "node";');

  const compiler = webpack([
    {
      name: 'node',
      context: root,
      target: 'node',
      entry: nodeEntry,
      mode: 'development',
      output: {
        path: nodeOutput,
        filename: 'node.js',
        publicPath: () => '/node/'
      }
    },
    {
      name: 'web',
      target: 'web',
      context: root,
      entry: webEntry,
      mode: 'development',
      output: {
        path: webOutput,
        filename: 'web.js',
        publicPath: '/web/'
      }
    }
  ]);

  if (compiler == null || !('compilers' in compiler)) {
    throw new TypeError('expected a MultiCompiler');
  }

  return { compiler, nodeOutput, webOutput };
}

function close(watching) {
  return new Promise((resolve, reject) => {
    watching.close(error => {
      if (error != null) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

test('MultiCompiler watches Node and Web but serves only Web output', async () => {
  let appServer;
  let middleware;

  const writePaths = [];
  const statsResults = [];
  const fs = createFsFromVolume(new Volume());
  const root = mkdtempSync(join(tmpdir(), 'webpack-multi-compiler-'));
  const { compiler, nodeOutput, webOutput } = createCompiler(root);
  const [nodeCompiler, webCompiler] = compiler.compilers;
  const originalNodeOutputFileSystem = nodeCompiler.outputFileSystem;

  try {
    middleware = await server(compiler, {
      fs,
      hot: false,
      writeToDisk(path) {
        writePaths.push(path);

        return false;
      },
      onCompilationDone(stats) {
        statsResults.push(stats);
      }
    });

    assert.equal(nodeCompiler.outputFileSystem, originalNodeOutputFileSystem);
    assert.equal(webCompiler.outputFileSystem, fs);
    assert.equal(existsSync(join(nodeOutput, 'node.js')), true);
    assert.equal(fs.existsSync(join(webOutput, 'web.js')), true);
    assert.equal(statsResults.length, 1);
    assert.equal('stats' in statsResults[0], true);
    assert.equal(statsResults[0].stats.length, 2);
    assert.equal(writePaths.length > 0, true);
    assert.equal(
      writePaths.every(path => path.startsWith(webOutput)),
      true
    );

    const app = new Koa();

    app.use(middleware);

    appServer = app.listen(0);

    await new Promise(resolve => appServer.once('listening', resolve));

    const address = appServer.address();
    const webResponse = await fetch(`http://127.0.0.1:${address.port}/web/web.js`);
    const nodeResponse = await fetch(`http://127.0.0.1:${address.port}/node/node.js`);

    assert.equal(webResponse.status, 200);
    assert.equal(nodeResponse.status, 404);
    assert.match(await webResponse.text(), /web/);
  } finally {
    if (appServer != null) {
      appServer.closeAllConnections?.();

      await new Promise(resolve => appServer.close(resolve));
    }

    if (middleware != null) {
      await close(middleware);
    }

    rmSync(root, { recursive: true, force: true });
  }
});

test('HMR output configuration is applied to Web compiler only', async () => {
  let middleware;

  const root = mkdtempSync(join(tmpdir(), 'webpack-multi-compiler-hot-'));
  const { compiler } = createCompiler(root);
  const [nodeCompiler, webCompiler] = compiler.compilers;
  const nodeHotUpdateChunkFilename = nodeCompiler.options.output.hotUpdateChunkFilename;
  const nodeHotUpdateMainFilename = nodeCompiler.options.output.hotUpdateMainFilename;

  try {
    middleware = await server(compiler);

    assert.equal(nodeCompiler.options.output.hotUpdateChunkFilename, nodeHotUpdateChunkFilename);
    assert.equal(nodeCompiler.options.output.hotUpdateMainFilename, nodeHotUpdateMainFilename);
    assert.match(webCompiler.options.output.hotUpdateChunkFilename, /\.hot-update\.js$/);
    assert.match(webCompiler.options.output.hotUpdateMainFilename, /\.hot-update\.json$/);
    assert.equal(existsSync(join(root, 'node-output', 'node.js')), true);
  } finally {
    if (middleware != null) {
      await close(middleware);
    }

    rmSync(root, { recursive: true, force: true });
  }
});

test('function publicPath is rejected only for Web compilers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'webpack-multi-compiler-public-path-'));
  const { compiler } = createCompiler(root);
  const [nodeCompiler, webCompiler] = compiler.compilers;

  try {
    assert.equal(typeof nodeCompiler.options.output.publicPath, 'function');

    webCompiler.options.output.publicPath = () => '/web/';

    await assert.rejects(server(compiler, { hot: false }), {
      name: 'TypeError',
      message: 'function type public path is not supported'
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('MultiCompiler serves shared public paths and prefers the most specific prefix', async () => {
  let appServer;
  let middleware;

  const fs = createFsFromVolume(new Volume());
  const entries = ['alpha', 'beta', 'boundary', 'root'];
  const root = mkdtempSync(join(tmpdir(), 'webpack-multi-compiler-shared-path-'));
  const configs = [
    {
      name: 'root',
      filename: 'assets/alpha.js',
      publicPath: '/',
      outputPath: join(root, 'root-output')
    },
    {
      name: 'alpha',
      filename: 'alpha.js',
      publicPath: '/assets/',
      outputPath: join(root, 'alpha-output')
    },
    {
      name: 'beta',
      filename: 'beta.js',
      publicPath: '/assets/',
      outputPath: join(root, 'beta-output')
    },
    {
      name: 'boundary',
      filename: '-old.js',
      publicPath: '/assets',
      outputPath: join(root, 'boundary-output')
    }
  ];

  try {
    mkdirSync(root, { recursive: true });

    for (const entry of entries) {
      writeFileSync(join(root, `${entry}.js`), `console.log("${entry}");`);
    }

    const compiler = webpack(
      configs.map(({ name, filename, publicPath, outputPath }) => ({
        name,
        target: 'web',
        context: root,
        mode: 'development',
        entry: join(root, `${name}.js`),
        output: {
          filename,
          publicPath,
          path: outputPath
        }
      }))
    );

    middleware = await server(compiler, { hot: false, fs });

    const app = new Koa();

    app.use(middleware);

    appServer = app.listen(0);

    await new Promise(resolve => appServer.once('listening', resolve));

    const address = appServer.address();
    const alphaResponse = await fetch(`http://127.0.0.1:${address.port}/assets/alpha.js`);
    const betaResponse = await fetch(`http://127.0.0.1:${address.port}/assets/beta.js`);
    const boundaryResponse = await fetch(`http://127.0.0.1:${address.port}/assets-old.js`);

    assert.equal(alphaResponse.status, 200);
    assert.equal(betaResponse.status, 200);
    assert.equal(boundaryResponse.status, 404);
    assert.match(await alphaResponse.text(), /alpha/);
    assert.match(await betaResponse.text(), /beta/);
  } finally {
    if (appServer != null) {
      appServer.closeAllConnections?.();

      await new Promise(resolve => appServer.close(resolve));
    }

    if (middleware != null) {
      await close(middleware);
    }

    rmSync(root, { recursive: true, force: true });
  }
});

test('MultiCompiler refreshes hash-based public paths after recompilation', async () => {
  let appServer;
  let middleware;
  let initialHash;
  let resolveNextStats;

  const statsResults = [];
  const nextStats = new Promise(resolve => {
    resolveNextStats = resolve;
  });
  const fs = createFsFromVolume(new Volume());
  const root = mkdtempSync(join(tmpdir(), 'webpack-multi-compiler-hash-path-'));
  const entry = join(root, 'web.js');
  const outputPath = join(root, 'web-output');

  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(entry, 'console.log("initial");');

    const compiler = webpack({
      entry,
      target: 'web',
      context: root,
      mode: 'development',
      watchOptions: {
        aggregateTimeout: 200
      },
      output: {
        path: outputPath,
        filename: 'main.js',
        publicPath: '/assets/[fullhash]/'
      }
    });

    middleware = await server(compiler, {
      fs,
      hot: false,
      onCompilationDone(stats) {
        statsResults.push(stats);

        if (statsResults.length > 1 && stats.hash !== initialHash) {
          resolveNextStats(stats);
        }
      }
    });

    const app = new Koa();

    app.use(middleware);

    appServer = app.listen(0);

    await new Promise(resolve => appServer.once('listening', resolve));

    const address = appServer.address();
    const getPublicPath = stats => stats.compilation.getPath('/assets/[fullhash]/');
    const initialStats = statsResults.at(-1);
    initialHash = initialStats.hash;
    const initialPublicPath = getPublicPath(initialStats);
    const initialResponse = await fetch(`http://127.0.0.1:${address.port}${initialPublicPath}main.js`);

    assert.equal(initialResponse.status, 200);
    assert.match(await initialResponse.text(), /initial/);

    writeFileSync(entry, 'console.log("updated content with a different length");');

    const updatedStats = await nextStats;
    const nextPublicPath = getPublicPath(updatedStats);
    const nextResponse = await fetch(`http://127.0.0.1:${address.port}${nextPublicPath}main.js`);

    assert.notEqual(nextPublicPath, initialPublicPath);
    assert.equal(nextResponse.status, 200);
    assert.match(await nextResponse.text(), /updated/);
  } finally {
    if (appServer != null) {
      appServer.closeAllConnections?.();

      await new Promise(resolve => appServer.close(resolve));
    }

    if (middleware != null) {
      await close(middleware);
    }

    rmSync(root, { recursive: true, force: true });
  }
});
