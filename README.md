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
npx vitest run --coverage   # unit tests (exact values, including the paper's running example), 100% required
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

The shapes are read as **closed**, as they are verified; the `shape-index` command closes them explicitly. The subset
of ShEx handled is:
- an IRI stem `[<stem>~] AND { … }` as `C_E`;
- `EachOf` and `OneOf`, turned into alternatives in disjunctive normal form (a group repeated more than once
  becomes one alternative with all its triple constraints);
- triple constraints with cardinalities;
- value expressions: datatypes with facets, node kinds, value sets, references, and `OR` of these.

Anything else (inverse constraints, triple-expression references) raises an error rather than being approximated
silently. An inline nested shape is read as `NONLITERAL`, which keeps every link.

## The shape index

The shape index is the input of SASS, as in the paper. `shape-index` writes it from a manifest into a folder:

```
<folder>/
├── shape-index.ttl              # the entries and, once computed, the ASK reach (si:Reach)
├── shapes/<dataset>.shexj       # the shapes of the dataset, closed (every ShExJ Shape has closed: true)
└── targets/<dataset>.targets.json
```

```turtle
@prefix si: <https://shapeIndex.com#> .

<urn:sass:shape-index>
  a si:ShapeIndex ;
  si:entry [ a si:Entry ; si:shape <http://example.org/UserShape> ; si:subweb <urn:dataset:e1> ;
    si:schema <shapes/e1.shexj> ] ;
  si:reach [ a si:Reach ; si:created "2026-11-28T00:00:00.000Z"^^<http://www.w3.org/2001/XMLSchema#dateTime> ; si:errors 0
    ; si:entry [ si:shape <http://example.org/UserShape> ; si:predicate <http://xmlns.com/foaf/0.1/knows> ; si:region <urn:sass:region:…> ]
  ] .
```

The documents are relative to the index, so the folder can be moved. The endpoint (`si:subweb`) can be a placeholder
such as `urn:dataset:<name>`, rewritten to the endpoint URL where the index is deployed. `readShapeIndex` loads an
index with its documents and reach; the Comunica actor uses it to build the LCGs when given a shape index.

## Commands

```sh
bun lib/cli.ts shape-index --manifest federation.json --out index/ [--iri <iri>]
bun lib/cli.ts ask-reach   --shape-index index/shape-index.ttl
bun lib/cli.ts lcg         --shape-index index/shape-index.ttl --out sass/
bun lib/cli.ts fedup       --manifest federation.json --out fedup-h0.nq [--dataset <name>]
```

`lcg` and `ask-reach` also take `--manifest` (with `--reach reach.json` for `lcg`, and `--out reach.json` for
`ask-reach`) instead of a shape index.

| Command | Output |
|---------|--------|
| `shape-index` | the folder of the shape index, above |
| `lcg` | `lcg-coarse.nq`, `lcg-refined.nq`, `lcg.json` |
| `ask-reach` | the reach in the shape index (`si:Reach`), or `reach.json` for a manifest: per (shape, predicate), the regions its objects reach, with the time of the queries and the number of failed queries |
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
| `index_file.ts` | the manifest |
| `shape_index.ts` | the shape index `SI` (Turtle with the `si:` vocabulary), its closed documents, and `si:Reach` |

A shape has the subject `n_s` (its label) only when its target can select blank nodes and `C_E` admits them. An
IRI stem admits no blank node, which is why the running example has no `ex:UserShape` subject.

The ASK step does not prune shapes with blank entities: an IRI filter cannot select their entities, so all their
regions are kept, which is sound. A query that fails or times out (`SHEX_TO_SUMMARY_TIMEOUT`, in milliseconds, 10
minutes by default) keeps what it would have pruned: a failed SELECT keeps every region of its predicate, and a failed
ASK counts as a positive answer. The failures are values of
[result-interface](https://github.com/constraintAutomaton/result-interface-ts), counted in the reach (`errors`).

The queries are sent concurrently, at most `SHEX_TO_SUMMARY_CONCURRENCY` at once to each endpoint (16 by default),
every endpoint at the same time: the (shape, predicate) pairs, the endpoints of a shape, and the ASK queries of a
region, once per endpoint and chunk of 200 objects. The regions kept do not depend on it. Once an ASK query of a
region is positive, those not sent yet are skipped, so with more queries at once, more of them are sent before the
positive answer, and more failures can be counted.

The shape index vocabulary namespace (`SI` in `index_file.ts`), and the properties `si:schema`, `si:targets`,
`si:reach`, `si:created`, `si:errors`, `si:predicate` and `si:region`, are placeholders, to be checked against the
vocabulary of the shape index paper.
