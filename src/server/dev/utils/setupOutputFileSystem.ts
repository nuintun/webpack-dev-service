/**
 * @module setupOutputFileSystem
 */

import { getWebCompilers } from '/server/utils';
import { InitialContext } from '/server/dev/interface';

export function setupOutputFileSystem(context: InitialContext): void {
  const { fs } = context.options;
  const compilers = getWebCompilers(context.compiler);

  for (const compiler of compilers) {
    compiler.outputFileSystem = fs;
  }
}
