/**
 * @module setupHooks
 */

import webpack from 'webpack';
import supportsColor from 'supports-color';
import { InitialContext } from '/server/dev/interface';
import { StatsOptions, UnionStats } from '/server/interface';
import { isMultiCompiler, PLUGIN_NAME, toStatsPreset } from '/server/utils';

function normalizeStatsOptions(statsOptions?: StatsOptions): webpack.StatsOptions {
  statsOptions = toStatsPreset(statsOptions);

  if (statsOptions.colors == null) {
    const { stdout, stderr } = supportsColor;

    statsOptions.colors = stdout !== false && stderr !== false;
  }

  return statsOptions;
}

function getStatsOptions(context: InitialContext): webpack.StatsOptions {
  const { compiler } = context;
  const { stats } = context.options;

  if (stats != null) {
    if (isMultiCompiler(compiler)) {
      return {
        children: compiler.compilers.map(() => {
          return normalizeStatsOptions(stats);
        })
      } as unknown as webpack.StatsOptions;
    }

    return normalizeStatsOptions(stats);
  }

  if (isMultiCompiler(compiler)) {
    return {
      children: compiler.compilers.map(({ options }) => {
        return normalizeStatsOptions(options.stats);
      })
    } as unknown as webpack.StatsOptions;
  }

  return normalizeStatsOptions(compiler.options.stats);
}

export function setupHooks(context: InitialContext): void {
  const { hooks } = context.compiler;
  const statsOptions = getStatsOptions(context);

  const invalid = (): void => {
    if (context.stats == null) {
      return;
    }

    // We are now in invalid state.
    context.stats = null;

    // Log compilation starting.
    context.logger.log('compilation starting...');
  };

  const {
    onCompilationDone = (stats: UnionStats, statsOptions: webpack.StatsOptions): void => {
      const printedStats = stats.toString(statsOptions);

      // Avoid extra empty line when `stats: 'none'`.
      if (printedStats) {
        context.logger.info(`build stats:\n${printedStats}`);
      }
    }
  } = context.options;

  const done = (stats: UnionStats): void => {
    // We are now on valid state
    context.stats = stats;

    // Do the stuff in nextTick, because bundle may be invalidated if a change happened while compiling.
    process.nextTick(() => {
      // Check if still in valid state and this compilation is current.
      if (context.stats === stats) {
        // Call onCompilationDone.
        onCompilationDone(stats, statsOptions);

        // Callbacks.
        const { callbacks } = context;

        // Call callbacks if there are any.
        if (callbacks.length > 0) {
          // Clear callbacks.
          context.callbacks = [];

          // Call callbacks.
          for (const callback of callbacks) {
            callback(stats);
          }
        }

        // Log compilation finished.
        context.logger.log('compilation finished');
      }
    });
  };

  hooks.done.tap(PLUGIN_NAME, done);
  hooks.invalid.tap(PLUGIN_NAME, invalid);
  hooks.watchRun.tap(PLUGIN_NAME, invalid);
}
