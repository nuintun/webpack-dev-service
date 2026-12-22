/**
 * @module webpack.config
 */

import Koa from 'koa';
import webpack from 'webpack';
import type { IFs } from 'memfs';
import compress from 'koa-compress';
import { resolve } from 'node:path';
import type { Options } from 'webpack-dev-service';
import { createFsFromVolume, Volume } from 'memfs';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import { server as dev } from 'webpack-dev-service';
import MiniCssExtractPlugin from 'mini-css-extract-plugin';

type FileSystem = Options['fs'] & {
  createReadStream: IFs['createReadStream'];
};

const progress = {
  percentBy: 'entries'
} as const;

// HTTP client error codes.
const HTTP_CLIENT_ERROR_CODES = new Set([
  'EOF', // End of file - client closed connection.
  'EPIPE', // Broken pipe - client disconnected.
  'ECANCELED', // Operation canceled.
  'ECONNRESET', // Connection reset by peer.
  'ECONNABORTED', // Connection aborted.
  'ERR_STREAM_PREMATURE_CLOSE' // Stream closed before finishing.
]);

const entryHTML = resolve('wwwroot/index.html');

function createMemfs() {
  const volume = new Volume();

  return createFsFromVolume(volume) as FileSystem;
}

const html = {
  xhtml: true,
  minify: false,
  title: 'Webpack',
  filename: entryHTML,
  template: resolve('index.ejs'),
  templateParameters: { lang: 'en' },
  favicon: resolve('src/images/favicon.ico'),
  meta: { 'theme-color': '#4285f4', viewport: 'width=device-width,initial-scale=1.0' }
};

const compiler = webpack({
  name: 'React',
  mode: 'development',
  context: resolve('src'),
  entry: resolve('src/index.tsx'),
  output: {
    allowOutside: [resolve('wwwroot')],
    publicPath: '/public/',
    filename: `js/[name].js`,
    chunkFilename: `js/[name].js`,
    path: resolve('wwwroot/public'),
    assetModuleFilename: `[path][name][ext]`
  },
  module: {
    rules: [
      {
        oneOf: [
          {
            test: /\\.[jt]sx?$/i,
            exclude: /[\\\\/]node_modules[\\\\/]/,
            use: [
              {
                loader: 'swc-loader',
                options: {
                  jsc: {
                    externalHelpers: true,
                    parser: {
                      tsx: true,
                      syntax: 'typescript'
                    },
                    transform: {
                      react: {
                        runtime: 'automatic'
                      }
                    }
                  },
                  env: {
                    targets: ['defaults', 'not IE >= 0']
                  }
                }
              }
            ]
          },
          {
            test: /\\.css$/i,
            exclude: /[\\\\/]node_modules[\\\\/]/,
            use: [
              {
                loader: MiniCssExtractPlugin.loader
              },
              {
                loader: 'css-loader',
                options: {
                  esModule: true,
                  modules: {
                    auto: true,
                    namedExport: true,
                    localIdentName: '[local]-[hash:8]',
                    exportLocalsConvention: 'camel-case-only'
                  }
                }
              }
            ]
          },
          {
            test: /\\.(svg|mp4)$/i,
            type: 'asset/resource',
            exclude: /[\\\\/]node_modules[\\\\/]/
          }
        ]
      }
    ]
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.jsx']
  },
  plugins: [
    new HtmlWebpackPlugin(html),
    new MiniCssExtractPlugin({
      ignoreOrder: true,
      filename: 'css/[name].css',
      chunkFilename: 'css/[name].css'
    }),
    new webpack.ProgressPlugin(progress)
  ],
  watchOptions: {
    aggregateTimeout: 256
  },
  stats: {
    all: false,
    assets: true,
    colors: true,
    errors: true,
    timings: true,
    version: true,
    warnings: true,
    errorsCount: true,
    warningsCount: true,
    groupAssetsByPath: true
  },
  devtool: 'eval-cheap-module-source-map'
});

const port = 8000;
const app = new Koa();
const fs = createMemfs();
const server = await dev(compiler, {
  fs,
  headers: {
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  }
});

app.use(
  compress({
    br: false
  })
);

app.use(server);

app.use(async ctx => {
  ctx.type = 'text/html; charset=utf-8';
  ctx.body = fs.createReadStream(entryHTML);
});

app.on('error', error => {
  if (!HTTP_CLIENT_ERROR_CODES.has(error.code)) {
    console.error(error);
  }
});

app.listen(port, () => {
  server.logger.info(`server run at: \\x1b[36mhttp://127.0.0.1:${port}\\x1b[0m`);
});
