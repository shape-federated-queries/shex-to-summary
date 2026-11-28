/**
 * The input of the summaries: a manifest of the federation, mapping each dataset to its endpoint, the ShExC
 * schema of its shapes, their targets, and optionally its data (for the FedUP summary); and the shape index
 * `SI = {s_i ↦ IRI_i}` it defines, in which each shape is stored by the endpoint of its dataset.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { IndexEntry } from './lcg';
import { parseShExC, readShapes, type TargetDescription } from './shapes';

export interface ManifestDataset {
  readonly name: string;
  readonly endpoint: string;
  readonly shex: string;
  /** A `targets.json` file ({ targets: [{ label, selector }] }), or none for unknown targets. */
  readonly targets?: string;
  /** The data of the dataset (N-Triples or Turtle), for the FedUP summary. */
  readonly data?: string;
}

export interface Manifest {
  readonly datasets: readonly ManifestDataset[];
}

/** Reads a manifest; relative paths are resolved against its folder. */
export function readManifest(path: string): Manifest {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
  const folder = dirname(path);
  return {
    datasets: raw.datasets.map(dataset => ({
      ...dataset,
      shex: resolve(folder, dataset.shex),
      ...dataset.targets === undefined ? {} : { targets: resolve(folder, dataset.targets) },
      ...dataset.data === undefined ? {} : { data: resolve(folder, dataset.data) },
    })),
  };
}

/** The shape index of a manifest. */
export function shapeIndex(manifest: Manifest): IndexEntry[] {
  return manifest.datasets.flatMap((dataset) => {
    const targets = dataset.targets === undefined ?
      undefined :
      (JSON.parse(readFileSync(dataset.targets, 'utf8')) as { targets: TargetDescription[] }).targets;
    return readShapes(parseShExC(readFileSync(dataset.shex, 'utf8')), targets)
      .map(shape => ({ shape, endpoints: [ dataset.endpoint ] }));
  });
}

/**
 * The namespace of the shape index vocabulary. It must match the vocabulary of the shape index paper (tam2025);
 * this value is a placeholder to be confirmed.
 */
export const SI = 'https://shapeIndex.com#';

/** The shape index in Turtle, with the shape index vocabulary. */
export function shapeIndexTurtle(index: readonly IndexEntry[], iri: string): string {
  const entries = index.flatMap(entry => entry.endpoints.map(endpoint =>
    `  si:entry [ a si:Entry ; si:shape <${entry.shape.label}> ; si:subweb <${endpoint}> ]`));
  return `@prefix si: <${SI}> .\n\n<${iri}>\n  a si:ShapeIndex ;\n${entries.join(' ;\n')} .\n`;
}
