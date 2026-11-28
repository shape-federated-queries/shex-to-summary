# shex-to-summary

Builds the summaries used for federated source selection over SPARQL endpoints:

- the **LCGs** of a shape index, for SASS (shape-aware source selection, the paper's §4.2), from ShEx shapes;
- the **summary of the original FedUP** (`ψ_h`, FedUP-H0), from the data of the endpoints, so that FedUP and SASS
  can be compared in the same engine.

The summaries are files: N-Quads with one named graph per LCG or per endpoint, and JSON for the information kept
outside the graphs. The Comunica actor `@comunica/actor-optimize-query-operation-result-aware-source-selection`
reads them. The `sass` branch of the Comunica fork includes this repository as a git submodule
(`external/shex-to-summary`) and depends on it as a `file:` package, so the summary builder is pinned by the Comunica
commit and the actor shares its code (`summarizeIri`).

## Install, build, test

```sh
bun install
bun run build        # dist/index.js, dist/cli.js and the types
npx vitest run       # unit tests (exact values, including the paper's running example)
npx eslint lib test
```

## Input: the federation manifest

```json
{
  "datasets": [
    {
      "name": "GeoNames",
      "endpoint": "http://localhost:8905/sparql",
      "shex": "shapes/GeoNames/authority/iri_regex.shex",
      "targets": "shapes/GeoNames/authority/iri_regex.targets.json",
      "data": "data/GeoNames.nt"
    }
  ]
}
```

Each dataset is served by one endpoint, which stores its shapes: the shape index maps every shape of `shex` to
`endpoint`. Relative paths resolve against the folder of the manifest.
- `targets` is a `targets.json` of the shape generator (`{ "targets": [{ "label", "selector" }] }`). It is the
  shape map: each selector is an authority selector, or a blank-node selector `?r <p> ?s FILTER(isBlank(?s))`.
  Without it, targets are unknown and select every IRI.
- `data` (N-Triples or Turtle) is only needed for the FedUP summary.

The shapes are read as **closed**. The subset of ShEx handled is:
- an IRI stem `[<stem>~] AND { … }` as `C_E`;
- `EachOf` and `OneOf`, turned into alternatives in disjunctive normal form (a group repeated more than once
  becomes one alternative with all its triple constraints);
- triple constraints with cardinalities;
- value expressions: datatypes with facets, node kinds, value sets, references, and `OR` of these.

Anything else (inverse constraints, triple-expression references) raises an error rather than being approximated
silently. An inline nested shape is read as `NONLITERAL`, which keeps every link.

## Commands

```sh
bun lib/cli.ts lcg       --manifest federation.json --out sass/ [--reach reach.json]
bun lib/cli.ts ask-reach --manifest federation.json --out reach.json
bun lib/cli.ts fedup     --manifest federation.json --out fedup-h0.nq [--dataset <name>]
```

| Command | Output |
|---------|--------|
| `lcg` | `shape-index.ttl`, `lcg-coarse.nq`, `lcg-refined.nq`, `lcg.json` |
| `ask-reach` | `reach.json`: per (shape, predicate), the regions its objects reach, with the time of the queries (`si:Reach`) |
| `fedup` | the FedUP summary, one named graph per endpoint (the endpoint IRI). The data is streamed, so only the summary is held in memory; `--dataset` summarizes one dataset, to run the datasets in parallel and merge the sorted outputs |

`lcg.json` holds, for each LCG:
- its IRI (the name of its graph);
- its level (`coarse` or `refined`) and the index of its alternative;
- its shape and its subject;
- its endpoints `E(ℓ)`;
- its triples and its identifiers.

It also holds:
- the constraint `C_O` of every identifier;
- the regions, with their shapes;
- `ent(s)` of every shape, as patterns;
- the shapes with blank entities.

## How the modules map to the paper

| Module | Paper |
|--------|-------|
| `shapes.ts` | Def. Shape `s = (t, C_E, TC)`: target from the selector, `C_E` from the IRI stem, `TC` as alternatives, the options `C_O` of each triple constraint (a value set gives one single allowed value per value) |
| `regions.ts` | `ent(s)` and Def. Regions. An authority `A` is the IRI `A` and every IRI continuing it with `/`, `?` or `#`, since a smaller `ent(s)` would be unsound. Regions are found from one witness per class of IRIs that the patterns cannot tell apart |
| `lcg.ts` | Def. LCGs: `subj`, `obj`, `N(c)`, the shared identifiers `ι_{C_O}`, `π(u, s)`, the coarse and refined `σ(s)`, `Ψ(SI)` |
| `ask_reach.ts` | the ASK queries and `si:Reach`, in the two-step form: retrieve the objects, then ask the endpoints of the region |
| `fedup.ts` | FedUP's `ModuloOnSuffix(0)`, with `java.net.URI` host semantics (checked against Java on 19,470 IRIs) |
| `index_file.ts` | the manifest and the shape index `SI` (Turtle with the `si:` vocabulary) |

A shape has the subject `n_s` (its label) only when its target can select blank nodes and `C_E` admits them. An
IRI stem admits no blank node, which is why the running example has no `ex:UserShape` subject.

The ASK step does not prune shapes with blank entities: an IRI filter cannot select their entities, so all their
regions are kept, which is sound.

The shape index vocabulary namespace (`SI` in `index_file.ts`) is a placeholder, to be checked against the
vocabulary of the shape index paper.
