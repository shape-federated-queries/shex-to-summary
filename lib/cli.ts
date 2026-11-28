#!/usr/bin/env node
/**
 * Command line of shex-to-summary.
 *
 *   shex-to-summary shape-index --manifest <manifest.json> --out <folder> [--iri <iri>]
 *     writes the shape index: shapes/<dataset>.shexj (the shapes closed), targets/, and shape-index.ttl
 *   shex-to-summary lcg (--shape-index <shape-index.ttl> | --manifest <manifest.json> [--reach <reach.json>])
 *       --out <folder>
 *     writes lcg-coarse.nq, lcg-refined.nq and lcg.json (SASS), with the reach of the shape index if any
 *   shex-to-summary ask-reach (--shape-index <shape-index.ttl> | --manifest <manifest.json> --out <reach.json>)
 *     runs the ASK queries of the regions reached by the options admitting IRIs, against the endpoints, and records
 *     the reach in the shape index (si:Reach), or in a JSON file for a manifest
 *   shex-to-summary fedup --manifest <manifest.json> --out <summary.nq> [--dataset <name>]
 *     writes the FedUP summary of the data of every dataset (or of one), streaming the data
 */
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { askReach, readReach, writeReach } from './ask_reach';
import { summarizeStream } from './fedup';
import { readManifest, shapeIndex } from './index_file';
import type { IndexEntry, Reach } from './lcg';
import { buildLcgs, toNQuads } from './lcg';
import { readShapeIndex, writeReachToShapeIndex, writeShapeIndex } from './shape_index';

const USAGE = 'usage: shex-to-summary shape-index|lcg|ask-reach|fedup (--manifest <file> | --shape-index <file>) ' +
  '[--out <path>]\n';

export async function main(argv: readonly string[]): Promise<number> {
  const [ command, ...rest ] = argv;
  const { values } = parseArgs({
    args: [ ...rest ],
    options: {
      'manifest': { type: 'string' },
      'shape-index': { type: 'string' },
      'out': { type: 'string' },
      'reach': { type: 'string' },
      'dataset': { type: 'string' },
      'iri': { type: 'string' },
    },
  });
  const input = (): { index: IndexEntry[]; reach: Reach } => values['shape-index'] === undefined ?
      {
        index: shapeIndex(readManifest(values.manifest!)),
        reach: values.reach === undefined ? new Map() : readReach(values.reach),
      } :
    readShapeIndex(values['shape-index']);
  const hasInput = values.manifest !== undefined || values['shape-index'] !== undefined;
  switch (command) {
    case 'shape-index': {
      if (values.manifest === undefined || values.out === undefined) {
        break;
      }
      const index = writeShapeIndex(readManifest(values.manifest), values.out, values.iri ?? 'urn:sass:shape-index');
      process.stdout.write(`${index.entries.length} entries\n`);
      return 0;
    }
    case 'lcg': {
      if (!hasInput || values.out === undefined) {
        break;
      }
      const { index, reach } = input();
      const lcgs = buildLcgs(index, reach);
      mkdirSync(values.out, { recursive: true });
      writeFileSync(join(values.out, 'lcg-coarse.nq'), toNQuads(lcgs, 'coarse'));
      writeFileSync(join(values.out, 'lcg-refined.nq'), toNQuads(lcgs, 'refined'));
      writeFileSync(join(values.out, 'lcg.json'), `${JSON.stringify(lcgs, null, 2)}\n`);
      process.stdout.write(`${lcgs.lcgs.length} LCGs, ${lcgs.regions.length} regions, ` +
        `${Object.keys(lcgs.identifiers).length} identifiers\n`);
      return 0;
    }
    case 'ask-reach': {
      if (values['shape-index'] === undefined && (values.manifest === undefined || values.out === undefined)) {
        break;
      }
      const reach = await askReach(input().index);
      if (values['shape-index'] !== undefined) {
        writeReachToShapeIndex(values['shape-index'], reach);
      }
      if (values.out !== undefined) {
        writeReach(values.out, reach);
      }
      process.stdout.write(`${reach.entries.length} entries, ${reach.errors} failed queries\n`);
      return 0;
    }
    case 'fedup': {
      if (values.manifest === undefined || values.out === undefined) {
        break;
      }
      const manifest = readManifest(values.manifest);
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
  process.stderr.write(USAGE);
  return 2;
}

// The process entry point, run by the command-line test in a child process, where coverage is not measured.
/* v8 ignore start */
if (import.meta.main) {
  main(process.argv.slice(2)).then(code => process.exit(code), (error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(1);
  });
}
/* v8 ignore stop */
