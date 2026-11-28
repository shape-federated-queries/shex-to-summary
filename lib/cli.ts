#!/usr/bin/env node
/**
 * Command line of shex-to-summary.
 *
 *   shex-to-summary lcg --manifest <manifest.json> --out <folder> [--reach <reach.json>]
 *     writes shape-index.ttl, lcg-coarse.nq, lcg-refined.nq and lcg.json (SASS)
 *   shex-to-summary ask-reach --manifest <manifest.json> --out <reach.json>
 *     runs the ASK queries of the regions reached by the options admitting IRIs, against the endpoints
 *   shex-to-summary fedup --manifest <manifest.json> --out <summary.nq> [--dataset <name>]
 *     writes the FedUP summary of the data of every dataset (or of one), streaming the data
 */
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { askReach, readReach, writeReach } from './ask_reach';
import { summarizeStream } from './fedup';
import { readManifest, shapeIndex, shapeIndexTurtle } from './index_file';
import { buildLcgs, toNQuads } from './lcg';

export async function main(argv: readonly string[]): Promise<number> {
  const [ command, ...rest ] = argv;
  const { values } = parseArgs({
    args: [ ...rest ],
    options: {
      manifest: { type: 'string' },
      out: { type: 'string' },
      reach: { type: 'string' },
      dataset: { type: 'string' },
    },
  });
  if (values.manifest === undefined || values.out === undefined) {
    process.stderr.write('usage: shex-to-summary lcg|ask-reach|fedup --manifest <file> --out <path>\n');
    return 2;
  }
  const manifest = readManifest(values.manifest);
  switch (command) {
    case 'lcg': {
      const index = shapeIndex(manifest);
      const lcgs = buildLcgs(index, values.reach === undefined ? undefined : readReach(values.reach));
      mkdirSync(values.out, { recursive: true });
      writeFileSync(join(values.out, 'shape-index.ttl'), shapeIndexTurtle(index, 'urn:sass:shape-index'));
      writeFileSync(join(values.out, 'lcg-coarse.nq'), toNQuads(lcgs, 'coarse'));
      writeFileSync(join(values.out, 'lcg-refined.nq'), toNQuads(lcgs, 'refined'));
      writeFileSync(join(values.out, 'lcg.json'), `${JSON.stringify(lcgs, null, 2)}\n`);
      process.stdout.write(`${lcgs.lcgs.length} LCGs, ${lcgs.regions.length} regions, ` +
        `${Object.keys(lcgs.identifiers).length} identifiers\n`);
      return 0;
    }
    case 'ask-reach': {
      const reach = await askReach(shapeIndex(manifest));
      writeReach(values.out, reach);
      return 0;
    }
    case 'fedup': {
      const quads = new Set<string>();
      const datasets = manifest.datasets.filter(dataset => values.dataset === undefined ||
        dataset.name === values.dataset);
      if (datasets.length === 0) {
        throw new Error(`no dataset ${values.dataset} in the manifest`);
      }
      for (const dataset of datasets) {
        if (dataset.data === undefined) {
          throw new Error(`${dataset.name}: no data in the manifest`);
        }
        await summarizeStream(createReadStream(dataset.data), dataset.endpoint, quads);
      }
      writeFileSync(values.out, [ ...quads ].sort().map(quad => `${quad}\n`).join(''));
      process.stdout.write(`${quads.size} quads\n`);
      return 0;
    }
    default:
      process.stderr.write(`unknown command ${command}\n`);
      return 2;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(code => process.exit(code), (error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(1);
  });
}
